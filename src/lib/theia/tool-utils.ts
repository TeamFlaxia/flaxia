// Flaxia Theia tool helpers: canonical JSON, argument validation, hashing and
// output bounding. Pure TypeScript with no new dependencies.
import type { TheiaJsonSchema } from './types.ts';

/** Canonical JSON (sorted object keys, undefined values omitted). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/** 64-bit FNV-1a digest of the canonical arguments as 16 hex characters. */
export function hashArgs(args: unknown): string {
  const FNV_OFFSET = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(canonicalJson(args))) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

function matchesType(type: NonNullable<TheiaJsonSchema['type']>, value: unknown): boolean {
  switch (type) {
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

/** Validate the basic JSON-schema subset used by tool manifests. */
export function validateArgs(schema: TheiaJsonSchema, value: unknown, path = 'args'): string[] {
  const errors: string[] = [];
  if (schema.type && !matchesType(schema.type, value)) {
    errors.push(`${path} must be ${schema.type}`);
    return errors;
  }
  if (schema.enum && !schema.enum.some((candidate) => canonicalJson(candidate) === canonicalJson(value))) {
    errors.push(`${path} must be one of ${schema.enum.map((entry) => canonicalJson(entry)).join(', ')}`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (schema.required) {
      for (const key of schema.required) {
        if (record[key] === undefined) errors.push(`${path}.${key} is required`);
      }
    }
    if (schema.properties) {
      for (const [key, propertySchema] of Object.entries(schema.properties)) {
        if (record[key] === undefined) continue;
        errors.push(...validateArgs(propertySchema, record[key], `${path}.${key}`));
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let index = 0; index < value.length; index += 1) {
      errors.push(...validateArgs(schema.items, value[index], `${path}[${index}]`));
    }
  }
  return errors;
}

export interface BoundedText {
  text: string;
  truncated: boolean;
}

const TRUNCATION_NOTE = '\n…[truncated]';

export function boundText(text: string, maxChars: number): BoundedText {
  if (text.length <= maxChars) return { text, truncated: false };
  if (maxChars <= 0) return { text: '', truncated: true };
  if (maxChars <= TRUNCATION_NOTE.length) {
    return { text: TRUNCATION_NOTE.slice(0, maxChars), truncated: true };
  }
  const keep = Math.max(0, maxChars - TRUNCATION_NOTE.length);
  return { text: `${text.slice(0, keep)}${TRUNCATION_NOTE}`, truncated: true };
}

export function boundOutput(output: unknown, maxChars: number): { output: unknown; truncated: boolean } {
  if (typeof output === 'string') {
    const bounded = boundText(output, maxChars);
    return { output: bounded.text, truncated: bounded.truncated };
  }
  const json = canonicalJson(output);
  if (json.length <= maxChars) return { output, truncated: false };
  return { output: boundText(json, maxChars).text, truncated: true };
}

/** JSON round-trip metadata so only JSON-safe values reach session events. */
export function jsonSafeMeta(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
