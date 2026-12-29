// Flaxia Theia thinking timeline: turns the chat transcript's tool/approval log
// entries into concise, localisable timeline items for the collapsible panel.
import type { TheiaTranscriptEntry } from './chat-transcript.ts';
import { THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS } from './chat-transcript.ts';
import { THEIA_SPAWN_SUBAGENT_TOOL_NAME } from './subagent.ts';

export type TheiaThinkKind = 'tool' | 'approval' | 'step' | 'done';

export type TheiaThinkStatus = 'pending' | 'ok' | 'error';

export interface TheiaThinkItem {
  key: string;
  kind: TheiaThinkKind;
  labelKey: string;
  params?: Record<string, string>;
  status?: TheiaThinkStatus;
}

export interface TheiaThinkingOptions {
  running?: boolean;
  thinking?: boolean;
}

const THINKING_STEP_KEY = 'step:thinking';
const DONE_KEY = 'done';

function toolItem(entry: TheiaTranscriptEntry): TheiaThinkItem {
  const tool = entry.text.trim();
  const status = entry.status ?? 'ok';
  if (tool === THEIA_SPAWN_SUBAGENT_TOOL_NAME) {
    if (status === 'pending') {
      return { key: entry.key, kind: 'tool', labelKey: 'theia.subagent_running', status: 'pending' };
    }
    if (status === 'error') {
      return { key: entry.key, kind: 'tool', labelKey: 'theia.subagent_failed', status: 'error' };
    }
    return { key: entry.key, kind: 'tool', labelKey: 'theia.subagent_ran', status: 'ok' };
  }
  if (status === 'pending') {
    return tool
      ? { key: entry.key, kind: 'tool', labelKey: 'theia.running_tool_name', params: { tool }, status: 'pending' }
      : { key: entry.key, kind: 'tool', labelKey: 'theia.running_tool', status: 'pending' };
  }
  if (status === 'error') {
    return tool
      ? { key: entry.key, kind: 'tool', labelKey: 'theia.tool_failed', params: { tool }, status: 'error' }
      : { key: entry.key, kind: 'tool', labelKey: 'theia.tool', status: 'error' };
  }
  return tool
    ? { key: entry.key, kind: 'tool', labelKey: 'theia.tool_ran', params: { tool }, status: 'ok' }
    : { key: entry.key, kind: 'tool', labelKey: 'theia.tool', status: 'ok' };
}

function approvalItem(entry: TheiaTranscriptEntry): TheiaThinkItem {
  const status: TheiaThinkStatus = entry.decision ? (entry.decision === 'deny' ? 'error' : 'ok') : 'pending';
  return { key: entry.key, kind: 'approval', labelKey: entry.labelKey || 'theia.approval', status };
}

/**
 * Build the compact thinking timeline for one transcript group or the live
 * running slot. Completed groups end with a `Finished thinking` check; live
 * groups keep a pending `Thinking` step while reasoning or before any log.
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
      if (entry.text.trim() === THEIA_SPAWN_SUBAGENT_TOOL_NAME && entry.subagent?.steps.length) {
        const steps = entry.subagent.steps.slice(0, THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS);
        items.push(
          ...steps.map((step, index) => ({
            key: `${entry.key}:sub${index}`,
            kind: 'step' as const,
            labelKey: step.status === 'error' ? 'theia.tool_failed' : 'theia.tool_ran',
            params: { tool: step.tool },
            status: step.status,
          })),
        );
      }
    } else if (entry.role === 'approval') {
      items.push(approvalItem(entry));
    }
  }
  if (running && (options.thinking || items.length === 0)) {
    items.push({ key: THINKING_STEP_KEY, kind: 'step', labelKey: 'theia.thinking_phase', status: 'pending' });
  }
  if (!running) {
    items.push({ key: DONE_KEY, kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' });
  }
  return items;
}
