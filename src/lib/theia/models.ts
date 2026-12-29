// Flaxia Theia model provider presets (docs/theia.md §7).
//
// Keys live encrypted in the Personal Vault; model calls go through the
// wisp-worker LLM forwarder (`/llm/<provider>/...`). This module only builds
// URLs and validates credentials: it makes no network calls.
import type { TheiaProviderCredential, TheiaProviderId } from './types.ts';

export type TheiaProviderProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

export interface TheiaProviderPreset {
  id: TheiaProviderId;
  label: string;
  experimental: boolean;
  /** Path segment on the forwarder, e.g. `/llm/opencode-go`. */
  forwarderPath: string;
  /** Upstream base used by the forwarder (null for user-supplied BYOM endpoints). */
  upstreamBaseUrl: string | null;
  protocols: readonly TheiaProviderProtocol[];
  requiresBaseUrl: boolean;
  /** Session header the provider expects for per-conversation affinity. */
  sessionHeader?: string;
  /** Build the forwarder base URL for this provider. */
  llmBaseUrl(base: string): string;
}

export function normalizeTheiaBaseUrl(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('A Theia LLM base URL is required');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Theia LLM base URL: ${base}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Theia LLM base URL must be http(s): ${base}`);
  }
  return trimmed;
}

/**
 * Normalize a pasted API key: strip zero-width characters, whitespace, one
 * layer of wrapping quotes, and an accidentally pasted "Authorization: Bearer …"
 * header prefix. The header builder adds the Bearer scheme exactly once.
 */
export function normalizeTheiaApiKey(value: string): string {
  let key = value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const unquote = (input: string): string => {
    if (input.length < 2) return input;
    const first = input[0];
    if ((first === '"' || first === "'" || first === '`') && input.endsWith(first)) {
      return input.slice(1, -1).trim();
    }
    return input;
  };
  key = unquote(key);
  key = key.replace(/^authorization\s*:\s*/i, '').trim();
  key = key.replace(/^bearer(?:\s+|$)/i, '').trim();
  return unquote(key);
}

function providePreset(preset: Omit<TheiaProviderPreset, 'llmBaseUrl' | 'experimental'>): TheiaProviderPreset {
  return {
    ...preset,
    experimental: true,
    llmBaseUrl: (base: string) => `${normalizeTheiaBaseUrl(base)}${preset.forwarderPath}`,
  };
}

export const THEIA_PROVIDER_PRESETS: readonly TheiaProviderPreset[] = Object.freeze([
  providePreset({
    id: 'opencode-go',
    label: 'OpenCode Go',
    forwarderPath: '/llm/opencode-go',
    upstreamBaseUrl: 'https://opencode.ai/inference/go',
    protocols: ['openai-completions', 'anthropic-messages'],
    requiresBaseUrl: false,
    sessionHeader: 'x-opencode-session',
  }),
  providePreset({
    id: 'commandcode',
    label: 'CommandCode',
    forwarderPath: '/llm/commandcode',
    upstreamBaseUrl: 'https://api.commandcode.ai/provider/v1',
    protocols: ['openai-completions', 'openai-responses', 'anthropic-messages'],
    requiresBaseUrl: false,
    sessionHeader: 'CommandCode-Session-Id',
  }),
  providePreset({
    id: 'openrouter',
    label: 'OpenRouter',
    forwarderPath: '/llm/openrouter',
    upstreamBaseUrl: 'https://openrouter.ai/api/v1',
    protocols: ['openai-completions', 'openai-responses'],
    requiresBaseUrl: false,
  }),
  providePreset({
    id: 'byom',
    label: 'BYOM (custom endpoint)',
    forwarderPath: '/llm/byom',
    upstreamBaseUrl: null,
    protocols: ['openai-completions', 'openai-responses', 'anthropic-messages'],
    requiresBaseUrl: true,
  }),
]);

export function isTheiaProviderId(value: string): value is TheiaProviderId {
  return THEIA_PROVIDER_PRESETS.some((preset) => preset.id === value);
}

export function getTheiaProvider(id: TheiaProviderId): TheiaProviderPreset {
  const preset = THEIA_PROVIDER_PRESETS.find((entry) => entry.id === id);
  if (!preset) throw new Error(`Unknown Theia provider: ${String(id)}`);
  return preset;
}

/** Build a forwarder URL: `<base>/llm/<provider>/<path>?<search>`. */
export function buildTheiaLlmUrl(
  base: string,
  provider: TheiaProviderId,
  path: string,
  search?: string | URLSearchParams | Record<string, string>,
): string {
  const preset = getTheiaProvider(provider);
  const rawPath = path.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(rawPath) || rawPath.startsWith('//')) {
    throw new Error(`Theia LLM path must be relative: ${path}`);
  }
  const cleanPath = rawPath.replace(/^\/+/, '');
  const baseUrl = `${preset.llmBaseUrl(base)}/${cleanPath}`;
  let query = '';
  if (typeof search === 'string') {
    query = search.replace(/^\?/, '');
  } else if (search instanceof URLSearchParams) {
    query = search.toString();
  } else if (search) {
    query = new URLSearchParams(search).toString();
  }
  return query ? `${baseUrl}?${query}` : baseUrl;
}

/** Validate an encrypted Vault credential payload before storage/use. */
export function validateTheiaCredential(credential: Partial<TheiaProviderCredential> | unknown): string[] {
  const errors: string[] = [];
  if (!credential || typeof credential !== 'object') return ['Theia provider credential must be an object'];
  const record = credential as Record<string, unknown>;
  const provider = record.provider;
  if (typeof provider !== 'string' || !isTheiaProviderId(provider)) {
    errors.push(`Unknown Theia provider: ${String(provider)}`);
  }
  if (typeof record.apiKey !== 'string' || !normalizeTheiaApiKey(record.apiKey)) {
    errors.push('Theia provider credential requires an apiKey');
  }
  const baseUrl = record.baseUrl;
  if (baseUrl !== undefined) {
    if (typeof baseUrl !== 'string') {
      errors.push('Theia provider baseUrl must be a string');
    } else if (baseUrl.trim()) {
      try {
        normalizeTheiaBaseUrl(baseUrl);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    } else {
      errors.push('Theia provider baseUrl must not be empty');
    }
  } else if (provider === 'byom') {
    errors.push('BYOM credentials require a baseUrl');
  }
  const defaultModel = record.defaultModel;
  if (defaultModel !== undefined && (typeof defaultModel !== 'string' || !defaultModel.trim())) {
    errors.push('Theia provider defaultModel must be a non-empty string');
  }
  return errors;
}
