// Flaxia Theia chat transcript: turns the session event log into compact
// role-labelled entries for the chat view. Tool calls pair with their result
// into one entry; approvals pair the request with its decision. Turn start/end
// timestamps annotate assistant entries with the turn's elapsed time.

import type { TheiaSessionEvent } from './events.ts';
import type { TheiaApprovalDecision, TheiaSubagentStep } from './types.ts';

export const THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS = 32;
export const THEIA_MAX_SUBAGENT_DEPTH = 4;

export type TheiaTranscriptRole = 'user' | 'assistant' | 'tool' | 'approval';

export type TheiaTranscriptStatus = 'pending' | 'ok' | 'error';

export interface TheiaTranscriptSubagent {
  depth: number;
  status: string;
  steps: TheiaSubagentStep[];
}

export interface TheiaTranscriptEntry {
  key: string;
  role: TheiaTranscriptRole;
  labelKey: string;
  text: string;
  argsDetail?: string;
  detail?: string;
  status?: TheiaTranscriptStatus;
  decision?: TheiaApprovalDecision;
  cached?: boolean;
  isError?: boolean;
  /** Milliseconds from this entry's turn/start to its turn/end, when logged. */
  elapsedMs?: number;
  /** Bounded child summary attached to a spawn_subagent tool result. */
  subagent?: TheiaTranscriptSubagent;
}

/**
 * Sanitize an arbitrary step list into a bounded recursive step tree: invalid
 * entries are dropped, nesting is capped at depth 4 and at most `maxSteps`
 * valid steps are kept across the whole tree.
 */
export function sanitizeSubagentSteps(
  rawSteps: unknown,
  maxSteps = THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS,
): TheiaSubagentStep[] {
  if (!Array.isArray(rawSteps)) return [];
  const limit = Number.isFinite(maxSteps) ? Math.max(0, Math.floor(maxSteps)) : THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS;
  const budget = { count: limit };
  const parseStep = (value: unknown, stepDepth: number): TheiaSubagentStep | null => {
    if (stepDepth > THEIA_MAX_SUBAGENT_DEPTH || budget.count <= 0) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const step = value as Record<string, unknown>;
    const tool = typeof step.tool === 'string' ? step.tool.trim() : '';
    if (!tool) return null;
    const stepStatus = step.status;
    if (stepStatus !== 'ok' && stepStatus !== 'error') return null;
    budget.count -= 1;
    const parsed: TheiaSubagentStep = { tool, status: stepStatus };
    if (stepDepth < THEIA_MAX_SUBAGENT_DEPTH && budget.count > 0) {
      const rawChildren = Array.isArray(step.children) ? step.children : Array.isArray(step.steps) ? step.steps : null;
      if (rawChildren) {
        const children: TheiaSubagentStep[] = [];
        for (const rawChild of rawChildren) {
          if (budget.count <= 0) break;
          const child = parseStep(rawChild, stepDepth + 1);
          if (child) children.push(child);
        }
        if (children.length > 0) parsed.children = children;
      }
    }
    return parsed;
  };
  const steps: TheiaSubagentStep[] = [];
  for (const rawStep of rawSteps) {
    if (budget.count <= 0) break;
    const parsed = parseStep(rawStep, 0);
    if (parsed) steps.push(parsed);
  }
  return steps;
}

/**
 * Safely extract the bounded `meta.subagent` summary from a tool/result event.
 * Nested step arrays (`children` or `steps`) are parsed recursively. Malformed
 * shapes are ignored (returns undefined); invalid steps are skipped, nesting is
 * capped at depth 4 and at most 32 valid steps are kept across the whole tree.
 */
export function parseSubagentMeta(meta: Record<string, unknown> | undefined): TheiaTranscriptSubagent | undefined {
  try {
    if (!meta || typeof meta !== 'object') return undefined;
    const raw = meta.subagent;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const record = raw as Record<string, unknown>;
    const depth = record.depth;
    if (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0) return undefined;
    const status = record.status;
    if (typeof status !== 'string' || !status.trim()) return undefined;
    const rawSteps = record.steps;
    if (!Array.isArray(rawSteps)) return undefined;
    return {
      depth: Math.floor(depth),
      status,
      steps: sanitizeSubagentSteps(rawSteps, THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS),
    };
  } catch {
    return undefined;
  }
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

export function buildTheiaTranscript(events: readonly TheiaSessionEvent[]): TheiaTranscriptEntry[] {
  const entries: TheiaTranscriptEntry[] = [];
  const toolEntries = new Map<string, TheiaTranscriptEntry>();
  const approvalEntries = new Map<string, TheiaTranscriptEntry>();
  let turnStartedAt: number | null = null;
  let turnAssistantEntries: TheiaTranscriptEntry[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        turnStartedAt = event.at;
        turnAssistantEntries = [];
        break;
      case 'turn/end':
        if (turnStartedAt !== null) {
          const elapsed = Math.max(0, event.at - turnStartedAt);
          if (Number.isFinite(elapsed)) {
            for (const entry of turnAssistantEntries) entry.elapsedMs = elapsed;
          }
          turnStartedAt = null;
          turnAssistantEntries = [];
        }
        break;
      case 'user/message':
        entries.push({ key: `${event.seq}`, role: 'user', labelKey: 'theia.you', text: event.text });
        break;
      case 'assistant/message':
        if (event.text) {
          const entry: TheiaTranscriptEntry = {
            key: `${event.seq}`,
            role: 'assistant',
            labelKey: 'theia.assistant',
            text: event.text,
          };
          entries.push(entry);
          if (turnStartedAt !== null) turnAssistantEntries.push(entry);
        }
        break;
      case 'tool/call': {
        const entry: TheiaTranscriptEntry = {
          key: `${event.seq}`,
          role: 'tool',
          labelKey: 'theia.tool',
          text: event.tool,
          argsDetail: safeJson(event.args),
          status: 'pending',
        };
        entries.push(entry);
        toolEntries.set(event.callId, entry);
        break;
      }
      case 'tool/result': {
        const pending = toolEntries.get(event.callId);
        const isError = Boolean(event.isError);
        const subagent = parseSubagentMeta(event.meta);
        if (pending) {
          pending.status = isError ? 'error' : 'ok';
          pending.detail = safeJson(event.output);
          if (isError) pending.isError = true;
          if (subagent) pending.subagent = subagent;
        } else {
          entries.push({
            key: `${event.seq}`,
            role: 'tool',
            labelKey: 'theia.tool',
            text: event.tool,
            detail: safeJson(event.output),
            status: isError ? 'error' : 'ok',
            ...(isError ? { isError: true } : {}),
            ...(subagent ? { subagent } : {}),
          });
        }
        break;
      }
      case 'approval/asked': {
        const entry: TheiaTranscriptEntry = {
          key: `${event.seq}`,
          role: 'approval',
          labelKey: 'theia.approval',
          text: `${event.actionKind}: ${event.summary}`,
          detail: event.argsPreview,
        };
        entries.push(entry);
        approvalEntries.set(event.approvalId, entry);
        break;
      }
      case 'approval/decided': {
        const pending = approvalEntries.get(event.approvalId);
        if (pending) {
          pending.decision = event.decision;
          pending.cached = Boolean(event.cached);
        } else {
          entries.push({
            key: `${event.seq}`,
            role: 'approval',
            labelKey: 'theia.approval',
            text: event.approvalId,
            decision: event.decision,
            cached: Boolean(event.cached),
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return entries;
}

export interface TheiaTranscriptGroup {
  key: string;
  entry: TheiaTranscriptEntry | null;
  logs: TheiaTranscriptEntry[];
}

/**
 * Fold tool/approval log entries into the assistant message they led to so the
 * chat view can show only user/assistant bubbles and attach the logs as
 * expandable details.
 */
export function groupTheiaTranscriptEntries(entries: readonly TheiaTranscriptEntry[]): TheiaTranscriptGroup[] {
  const groups: TheiaTranscriptGroup[] = [];
  let pendingLogs: TheiaTranscriptEntry[] = [];
  const flushPendingLogs = (): void => {
    if (pendingLogs.length === 0) return;
    groups.push({
      key: `logs:${pendingLogs.map((entry) => entry.key).join('+')}`,
      entry: null,
      logs: pendingLogs,
    });
    pendingLogs = [];
  };

  for (const entry of entries) {
    if (entry.role === 'tool' || entry.role === 'approval') {
      pendingLogs.push(entry);
      continue;
    }
    if (entry.role === 'assistant') {
      groups.push({ key: entry.key, entry, logs: pendingLogs });
      pendingLogs = [];
      continue;
    }
    flushPendingLogs();
    groups.push({ key: entry.key, entry, logs: [] });
  }

  if (pendingLogs.length > 0) {
    const last = groups[groups.length - 1];
    if (last && last.entry?.role === 'assistant') {
      last.logs.push(...pendingLogs);
    } else {
      flushPendingLogs();
    }
  }

  return groups;
}
