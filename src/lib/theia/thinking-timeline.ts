// Flaxia Theia thinking timeline: turns the chat transcript's tool/approval log
// entries into concise, localisable timeline items for the collapsible panel.
import type { TheiaTranscriptEntry } from './chat-transcript.ts';
import { parseSubagentMeta, THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS } from './chat-transcript.ts';
import type { TheiaSessionEvent } from './events.ts';
import { THEIA_SPAWN_SUBAGENT_TOOL_NAME } from './subagent.ts';
import type { TheiaSubagentStep } from './types.ts';

export type TheiaThinkKind = 'thought' | 'tool' | 'approval' | 'step' | 'done';

export type TheiaThinkStatus = 'pending' | 'ok' | 'error';

export type TheiaThinkCategory = 'bash' | 'search' | 'read' | 'image' | 'subagent' | 'tool';

export interface TheiaThinkItem {
  key: string;
  kind: TheiaThinkKind;
  labelKey: string;
  params?: Record<string, string>;
  status?: TheiaThinkStatus;
  category?: TheiaThinkCategory;
  tool?: string;
  argsDetail?: string;
  detail?: string;
  isError?: boolean;
  children?: TheiaThinkItem[];
  live?: boolean;
}

export interface TheiaThinkingOptions {
  running?: boolean;
  thinking?: boolean;
}

export interface TheiaTurnSummary {
  thoughts: number;
  tools: number;
}

const THINKING_STEP_KEY = 'step:thinking';
const DONE_KEY = 'done';
const MAX_SUBAGENT_DEPTH = 4;
const INPUT_MAX_CHARS = 120;

const CATEGORY_TOOLS: Record<Exclude<TheiaThinkCategory, 'subagent' | 'tool'>, readonly string[]> = {
  bash: ['run_command', 'bash', 'shell', 'exec', 'terminal', 'command', 'run_shell'],
  read: ['read', 'read_file', 'readfile', 'view_file', 'open_file', 'cat', 'file_read', 'get_file'],
  search: ['search', 'web_search', 'search_about', 'search_web', 'google_search', 'browse', 'web_lookup', 'find'],
  image: ['image', 'image_generation', 'generate_image', 'view_image', 'screenshot', 'read_image', 'create_image'],
};

const INPUT_KEYS: Record<TheiaThinkCategory, readonly string[]> = {
  bash: ['command', 'cmd', 'script', 'input'],
  read: ['path', 'file', 'filename', 'target', 'url'],
  search: ['query', 'q', 'search', 'term', 'text', 'input', 'prompt'],
  image: ['prompt', 'path', 'url', 'image', 'input'],
  subagent: ['task', 'prompt', 'input'],
  tool: ['input', 'path', 'query', 'command', 'url', 'prompt', 'text', 'name'],
};

export function classifyTheiaTool(tool: string): TheiaThinkCategory {
  const normalized = tool.trim().toLowerCase();
  if (!normalized) return 'tool';
  if (normalized === THEIA_SPAWN_SUBAGENT_TOOL_NAME) return 'subagent';
  if (CATEGORY_TOOLS.bash.includes(normalized)) return 'bash';
  if (CATEGORY_TOOLS.read.includes(normalized)) return 'read';
  if (CATEGORY_TOOLS.search.includes(normalized)) return 'search';
  if (CATEGORY_TOOLS.image.includes(normalized)) return 'image';
  return 'tool';
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function compactInput(text: string): string {
  const collapsed = collapseWhitespace(text);
  if (collapsed.length <= INPUT_MAX_CHARS) return collapsed;
  return `${collapsed.slice(0, INPUT_MAX_CHARS)}…`;
}

function parseArgsJson(argsDetail: string | undefined): { parsed: boolean; value: unknown } {
  if (typeof argsDetail !== 'string' || !argsDetail.trim()) return { parsed: false, value: undefined };
  try {
    return { parsed: true, value: JSON.parse(argsDetail) };
  } catch {
    return { parsed: false, value: undefined };
  }
}

function firstStringField(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

/**
 * Extract the user-facing input (command, query, path, prompt) for a tool from
 * its pretty-printed argument JSON, collapsing whitespace and bounding length.
 */
export function extractTheiaThinkInput(category: TheiaThinkCategory, argsDetail: string | undefined): string {
  const keys = INPUT_KEYS[category];
  const parsed = parseArgsJson(argsDetail);
  if (!parsed.parsed) return compactInput(typeof argsDetail === 'string' ? argsDetail : '');
  if (typeof parsed.value === 'string') return compactInput(parsed.value);
  if (parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
    return compactInput(firstStringField(parsed.value as Record<string, unknown>, keys));
  }
  return '';
}

function categoryLabels(
  category: TheiaThinkCategory,
  argsDetail: string | undefined,
): { labelKey: string; params?: Record<string, string> } {
  const input = extractTheiaThinkInput(category, argsDetail);
  switch (category) {
    case 'bash':
      return input ? { labelKey: 'theia.think_bash', params: { input } } : { labelKey: 'theia.think_bash_only' };
    case 'read':
      return input ? { labelKey: 'theia.think_read', params: { path: input } } : { labelKey: 'theia.think_read_only' };
    case 'search':
      return input
        ? { labelKey: 'theia.think_search', params: { query: input } }
        : { labelKey: 'theia.think_search_only' };
    case 'image':
      return input ? { labelKey: 'theia.think_image', params: { input } } : { labelKey: 'theia.think_image_only' };
    default:
      return { labelKey: 'theia.tool' };
  }
}

function stepOnlyLabel(category: TheiaThinkCategory): string {
  switch (category) {
    case 'bash':
      return 'theia.think_bash_only';
    case 'read':
      return 'theia.think_read_only';
    case 'search':
      return 'theia.think_search_only';
    case 'image':
      return 'theia.think_image_only';
    default:
      return 'theia.tool';
  }
}

interface ThinkStepNode {
  tool: string;
  status: TheiaThinkStatus;
  children: ThinkStepNode[];
}

function normalizeStep(value: unknown, depth: number, remaining: { count: number }): ThinkStepNode | null {
  if (depth > MAX_SUBAGENT_DEPTH || remaining.count <= 0) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const tool = typeof record.tool === 'string' ? record.tool.trim() : '';
  if (!tool) return null;
  remaining.count -= 1;
  const status: TheiaThinkStatus = record.status === 'pending' ? 'pending' : record.status === 'error' ? 'error' : 'ok';
  const children: ThinkStepNode[] = [];
  if (depth < MAX_SUBAGENT_DEPTH && remaining.count > 0) {
    const rawChildren = Array.isArray(record.children)
      ? record.children
      : Array.isArray(record.steps)
        ? record.steps
        : null;
    if (rawChildren) {
      for (const child of rawChildren) {
        if (remaining.count <= 0) break;
        const normalized = normalizeStep(child, depth + 1, remaining);
        if (normalized) children.push(normalized);
      }
    }
  }
  return { tool, status, children };
}

function stepItem(node: ThinkStepNode, key: string, depth: number): TheiaThinkItem {
  const category = classifyTheiaTool(node.tool);
  let item: TheiaThinkItem;
  if (category === 'subagent') {
    const labelKey =
      node.status === 'error'
        ? 'theia.subagent_failed'
        : node.status === 'pending'
          ? 'theia.subagent_running'
          : 'theia.subagent_ran';
    item = { key, kind: 'step', labelKey, status: node.status, category: 'subagent', tool: node.tool };
  } else if (category === 'tool') {
    const labelKey =
      node.status === 'error'
        ? 'theia.tool_failed'
        : node.status === 'pending'
          ? 'theia.running_tool_name'
          : 'theia.tool_ran';
    item = {
      key,
      kind: 'step',
      labelKey,
      params: { tool: node.tool },
      status: node.status,
      category: 'tool',
      tool: node.tool,
    };
  } else {
    item = {
      key,
      kind: 'step',
      labelKey: stepOnlyLabel(category),
      status: node.status,
      category,
      tool: node.tool,
    };
  }
  if (node.children.length > 0 && depth < MAX_SUBAGENT_DEPTH) {
    item.children = node.children.map((child, index) => stepItem(child, `${key}:sub${index}`, depth + 1));
  }
  return item;
}

function subagentChildren(entry: TheiaTranscriptEntry, parentKey: string): TheiaThinkItem[] {
  const steps = entry.subagent?.steps;
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const remaining = { count: THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS };
  const children: TheiaThinkItem[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    if (remaining.count <= 0) break;
    const node = normalizeStep(steps[index], 0, remaining);
    if (node) children.push(stepItem(node, `${parentKey}:sub${index}`, 1));
  }
  return children;
}

function detailFields(entry: TheiaTranscriptEntry): Partial<TheiaThinkItem> {
  return {
    ...(entry.argsDetail !== undefined ? { argsDetail: entry.argsDetail } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    ...(entry.isError !== undefined ? { isError: entry.isError } : {}),
  };
}

function toolItem(entry: TheiaTranscriptEntry): TheiaThinkItem {
  const tool = entry.text.trim();
  const status: TheiaThinkStatus = entry.status ?? 'ok';
  const category = classifyTheiaTool(tool);
  const fields = detailFields(entry);
  if (category === 'subagent') {
    const labelKey =
      status === 'pending'
        ? 'theia.subagent_running'
        : status === 'error'
          ? 'theia.subagent_failed'
          : 'theia.subagent_ran';
    const item: TheiaThinkItem = { key: entry.key, kind: 'tool', labelKey, status, category, tool, ...fields };
    const children = subagentChildren(entry, entry.key);
    if (children.length > 0) item.children = children;
    return item;
  }
  if (category === 'tool') {
    const labelKey =
      status === 'pending'
        ? tool
          ? 'theia.running_tool_name'
          : 'theia.running_tool'
        : status === 'error'
          ? tool
            ? 'theia.tool_failed'
            : 'theia.tool'
          : tool
            ? 'theia.tool_ran'
            : 'theia.tool';
    const params = tool && labelKey !== 'theia.tool' ? { tool } : undefined;
    return {
      key: entry.key,
      kind: 'tool',
      labelKey,
      ...(params ? { params } : {}),
      status,
      category,
      tool,
      ...fields,
    };
  }
  const labels = categoryLabels(category, entry.argsDetail);
  return {
    key: entry.key,
    kind: 'tool',
    labelKey: labels.labelKey,
    ...(labels.params ? { params: labels.params } : {}),
    status,
    category,
    tool,
    ...fields,
  };
}

function approvalItem(entry: TheiaTranscriptEntry): TheiaThinkItem {
  const status: TheiaThinkStatus = entry.decision ? (entry.decision === 'deny' ? 'error' : 'ok') : 'pending';
  return {
    key: entry.key,
    kind: 'approval',
    labelKey: entry.labelKey || 'theia.approval',
    status,
    ...(entry.argsDetail !== undefined ? { argsDetail: entry.argsDetail } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
  };
}

/**
 * Build the compact thinking timeline for one transcript group or the live
 * running slot. Completed groups end with a `Finished thinking` check; live
 * groups keep a pending `Thinking now` row while reasoning or before any log.
 */
export function buildTheiaThinkingItems(
  logs: readonly TheiaTranscriptEntry[],
  options: TheiaThinkingOptions = {},
): TheiaThinkItem[] {
  const running = Boolean(options.running);
  const items: TheiaThinkItem[] = [];
  for (const entry of logs) {
    if (entry.role === 'tool') {
      items.push(toolItem(entry));
    } else if (entry.role === 'approval') {
      items.push(approvalItem(entry));
    }
  }
  if (running && (options.thinking || items.length === 0)) {
    items.push({
      key: THINKING_STEP_KEY,
      kind: 'thought',
      labelKey: 'theia.thinking_now',
      status: 'pending',
      live: true,
    });
  }
  if (!running) {
    items.push({ key: DONE_KEY, kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' });
  }
  return items;
}

function countSubagentSteps(steps: readonly TheiaSubagentStep[]): number {
  let count = 0;
  for (const step of steps) {
    count += 1;
    if (step.children) count += countSubagentSteps(step.children);
  }
  return count;
}

/**
 * Count the current/last turn's reasoning steps and tool uses for the header
 * summary ("Building the answer (N thoughts, M tool uses)"). A live turn adds
 * one in-flight thought; subagent child steps count recursively as tool uses.
 */
export function summarizeTheiaTurn(events: readonly TheiaSessionEvent[], running: boolean): TheiaTurnSummary {
  let lastStart = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/start') {
      lastStart = index;
      break;
    }
  }
  let relevant: readonly TheiaSessionEvent[];
  if (lastStart >= 0) relevant = events.slice(lastStart + 1);
  else relevant = running ? events : [];
  let thoughts = 0;
  let tools = 0;
  for (const event of relevant) {
    if (event.type === 'assistant/message') thoughts += 1;
    else if (event.type === 'tool/call') tools += 1;
    else if (event.type === 'tool/result') {
      const subagent = parseSubagentMeta(event.meta);
      if (subagent) tools += countSubagentSteps(subagent.steps);
    }
  }
  if (running) thoughts += 1;
  return { thoughts, tools };
}
