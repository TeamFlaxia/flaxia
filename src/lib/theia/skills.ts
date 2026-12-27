// Flaxia Theia skills: SKILL.md frontmatter parsing and a small registry.
//
// Skill instructions and tool references are separate from grants: a skill
// names tools it uses, but cannot grant access to them by itself.
import type { TheiaSkill } from './types.ts';

export class TheiaSkillParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TheiaSkillParseError';
  }
}

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function parseBoolean(value: string, key: string): boolean {
  const normalized = unquote(value).toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new TheiaSkillParseError(`SKILL.md frontmatter ${key} must be true or false`);
}

function parseToolsValue(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  let entries: string[];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    entries = trimmed
      .slice(1, -1)
      .split(',')
      .map((entry) => unquote(entry))
      .filter(Boolean);
  } else {
    entries = trimmed
      .split(',')
      .map((entry) => unquote(entry))
      .filter(Boolean);
  }
  return entries;
}

export function parseSkillMarkdown(source: string, sourcePath?: string): TheiaSkill {
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    throw new TheiaSkillParseError('SKILL.md must start with a --- frontmatter block');
  }
  const closing = normalized.indexOf('\n---', 4);
  if (closing === -1) throw new TheiaSkillParseError('SKILL.md frontmatter is missing its closing ---');
  const frontmatter = normalized.slice(4, closing);
  const afterClosing = normalized.slice(closing + 4);
  if (afterClosing && !afterClosing.startsWith('\n')) {
    throw new TheiaSkillParseError('SKILL.md frontmatter closing --- must be on its own line');
  }
  const body = afterClosing.replace(/^\n/, '').trim();

  const fields = new Map<string, string>();
  const tools: string[] = [];
  let collectingTools = false;
  for (const line of frontmatter.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (collectingTools && /^-\s+/.test(trimmed)) {
      const item = unquote(trimmed.replace(/^-\s+/, ''));
      if (item) tools.push(item);
      continue;
    }
    collectingTools = false;
    const separator = line.indexOf(':');
    if (separator <= 0) throw new TheiaSkillParseError(`Invalid SKILL.md frontmatter line: ${trimmed}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key === 'tools') {
      if (value === '') {
        collectingTools = true;
        continue;
      }
      tools.push(...parseToolsValue(value));
      continue;
    }
    fields.set(key, value);
  }

  const name = unquote(fields.get('name') ?? '');
  if (!name) throw new TheiaSkillParseError('SKILL.md frontmatter requires a name');
  if (!SKILL_NAME_RE.test(name)) throw new TheiaSkillParseError(`Invalid SKILL.md skill name: ${name}`);
  const description = unquote(fields.get('description') ?? '');
  if (!description) throw new TheiaSkillParseError('SKILL.md frontmatter requires a description');

  const skill: TheiaSkill = {
    name,
    description,
    disableModelInvocation: fields.has('disable-model-invocation')
      ? parseBoolean(fields.get('disable-model-invocation') ?? '', 'disable-model-invocation')
      : false,
    userInvocable: fields.has('user-invocable')
      ? parseBoolean(fields.get('user-invocable') ?? '', 'user-invocable')
      : true,
    tools,
    body,
  };
  const whenToUse = fields.get('whenToUse');
  if (whenToUse) skill.whenToUse = unquote(whenToUse);
  if (sourcePath) skill.source = sourcePath;
  return skill;
}

export class SkillRegistry {
  readonly #skills = new Map<string, TheiaSkill>();

  register(skill: TheiaSkill): void {
    if (this.#skills.has(skill.name)) throw new Error(`Theia skill already registered: ${skill.name}`);
    this.#skills.set(skill.name, skill);
  }

  list(): TheiaSkill[] {
    return [...this.#skills.values()];
  }

  get(name: string): TheiaSkill | undefined {
    return this.#skills.get(name);
  }

  /** Prompt text listing model-visible skills; bodies are loaded on demand. */
  catalogPrompt(): string {
    const visible = this.list()
      .filter((skill) => !skill.disableModelInvocation)
      .sort((left, right) => left.name.localeCompare(right.name));
    if (!visible.length) return 'No Theia skills are available.';
    const lines = ['Available Theia skills (catalog only; request a skill to load its instructions):'];
    for (const skill of visible) {
      const when = skill.whenToUse ? ` (when to use: ${skill.whenToUse})` : '';
      lines.push(`- ${skill.name}: ${skill.description}${when}`);
    }
    return lines.join('\n');
  }
}
