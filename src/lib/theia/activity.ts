// Flaxia Theia activity timeline: derives compact, UI-ready timeline entries
// and summary counts from the in-browser session event log. Pure TypeScript
// (no DOM) so the Activity tab can render without touching raw event shapes.

import type { TheiaSessionEvent } from './events.ts';
import type { TheiaApprovalDecision } from './types.ts';

export type TheiaActivityKind = 'turn' | 'user' | 'assistant' | 'tool' | 'approval' | 'receipt';

export type TheiaActivityTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface TheiaActivityEntry {
  key: string;
  kind: TheiaActivityKind;
  labelKey: string;
  title: string;
  detail?: string;
  statusKey?: string;
  tone: TheiaActivityTone;
  isError?: boolean;
  cached?: boolean;
  /** True while an approval/action entry is still waiting for a decision. */
  needsReview?: boolean;
}

export interface TheiaActivitySummary {
  events: number;
  turns: number;
  tools: number;
  errors: number;
  approvals: number;
  needsReview: number;
  running: boolean;
}

export type TheiaActivityFilter = 'all' | 'needs-review';

export interface TheiaActivityAuditEntry {
  key: string;
  kind: 'approval' | 'receipt';
  at: number;
  tool: string;
  labelKey: string;
  statusKey?: string;
  decision?: TheiaApprovalDecision;
  operationId?: string;
  tone: TheiaActivityTone;
  isError?: boolean;
  cached?: boolean;
}

/** Keep only the entries that match the selected Activity filter. */
export function filterTheiaActivityEntries(
  entries: readonly TheiaActivityEntry[],
  filter: TheiaActivityFilter,
): TheiaActivityEntry[] {
  if (filter === 'needs-review') {
    return entries.filter((entry) => entry.kind === 'approval' && entry.needsReview === true);
  }
  return entries.slice();
}

/**
 * Build the receipts/audit timeline from decided approvals and receipts.
 * Readable on purpose: tool name, decision/status, timestamp and cached flag.
 */
export function buildTheiaAuditTimeline(events: readonly TheiaSessionEvent[]): TheiaActivityAuditEntry[] {
  const timeline: TheiaActivityAuditEntry[] = [];
  const approvalTools = new Map<string, string>();
  for (const event of events) {
    if (event.type === 'approval/asked') {
      approvalTools.set(event.approvalId, event.tool);
    } else if (event.type === 'approval/decided') {
      const mapped = APPROVAL_DECISION[event.decision];
      const entry: TheiaActivityAuditEntry = {
        key: `${event.seq}`,
        kind: 'approval',
        at: event.at,
        tool: approvalTools.get(event.approvalId) ?? event.approvalId,
        labelKey: 'theia.activity_approval_decided',
        statusKey: mapped.key,
        decision: event.decision,
        tone: mapped.tone,
      };
      if (mapped.error) entry.isError = true;
      if (event.cached) entry.cached = true;
      timeline.push(entry);
    } else if (event.type === 'receipt') {
      const status = RECEIPT_STATUS[event.status] ?? { key: 'theia.activity_receipt', tone: 'neutral' as const };
      const entry: TheiaActivityAuditEntry = {
        key: `${event.seq}`,
        kind: 'receipt',
        at: event.at,
        tool: event.tool,
        labelKey: 'theia.activity_receipt',
        statusKey: status.key,
        operationId: event.operationId,
        tone: status.tone,
      };
      if (status.error) entry.isError = true;
      timeline.push(entry);
    }
  }
  return timeline;
}

export function safeActivityJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

const RECEIPT_STATUS: Record<string, { key: string; tone: TheiaActivityTone; error?: boolean }> = {
  running: { key: 'theia.activity_receipt_running', tone: 'accent' },
  succeeded: { key: 'theia.activity_receipt_succeeded', tone: 'success' },
  failed: { key: 'theia.activity_receipt_failed', tone: 'danger', error: true },
  timed_out: { key: 'theia.activity_receipt_timed_out', tone: 'warning', error: true },
  interrupted: { key: 'theia.activity_receipt_interrupted', tone: 'warning', error: true },
};

const APPROVAL_DECISION: Record<TheiaApprovalDecision, { key: string; tone: TheiaActivityTone; error?: boolean }> = {
  'allow-once': { key: 'theia.activity_decision_allow_once', tone: 'success' },
  'allow-conversation': { key: 'theia.activity_decision_allow_conversation', tone: 'success' },
  'allow-always': { key: 'theia.activity_decision_allow_always', tone: 'success' },
  deny: { key: 'theia.activity_decision_deny', tone: 'danger', error: true },
};

const TURN_END_REASON: Record<string, { key: string; tone: TheiaActivityTone; error?: boolean }> = {
  completed: { key: 'theia.activity_reason_completed', tone: 'success' },
  aborted: { key: 'theia.activity_reason_aborted', tone: 'warning' },
  'max-steps': { key: 'theia.activity_reason_max_steps', tone: 'warning' },
  error: { key: 'theia.activity_error', tone: 'danger', error: true },
};

/** Build timeline entries and counters from a session event log. */
export function buildTheiaActivity(events: readonly TheiaSessionEvent[]): {
  entries: TheiaActivityEntry[];
  summary: TheiaActivitySummary;
} {
  const entries: TheiaActivityEntry[] = [];
  const toolEntries = new Map<string, number>();
  const approvalEntries = new Map<string, number>();
  const summary: TheiaActivitySummary = {
    events: events.length,
    turns: 0,
    tools: 0,
    errors: 0,
    approvals: 0,
    needsReview: 0,
    running: false,
  };
  let openTurns = 0;

  for (const event of events) {
    switch (event.type) {
      case 'turn/start': {
        summary.turns += 1;
        openTurns += 1;
        entries.push({
          key: `${event.seq}`,
          kind: 'turn',
          labelKey: 'theia.activity_turn_started',
          title: event.turnId,
          tone: 'neutral',
        });
        break;
      }
      case 'turn/end': {
        openTurns = Math.max(0, openTurns - 1);
        const normalized = TURN_END_REASON[event.reason ?? 'completed'] ?? null;
        const entry: TheiaActivityEntry = {
          key: `${event.seq}`,
          kind: 'turn',
          labelKey: 'theia.activity_turn_ended',
          title: event.turnId,
          tone: normalized?.tone ?? (event.reason ? 'neutral' : 'success'),
        };
        if (normalized) {
          entry.statusKey = normalized.key;
          if (normalized.error) {
            entry.isError = true;
            summary.errors += 1;
          }
        } else if (event.reason) {
          entry.detail = event.reason;
        }
        entries.push(entry);
        break;
      }
      case 'user/message': {
        entries.push({
          key: `${event.seq}`,
          kind: 'user',
          labelKey: 'theia.you',
          title: event.text,
          tone: 'accent',
        });
        break;
      }
      case 'assistant/message': {
        const toolNames = event.toolCalls?.map((call) => call.tool).join(', ') ?? '';
        const title = event.text || toolNames;
        if (!title) break;
        entries.push({
          key: `${event.seq}`,
          kind: 'assistant',
          labelKey: 'theia.assistant',
          title,
          tone: 'neutral',
        });
        break;
      }
      case 'tool/call': {
        summary.tools += 1;
        const index = entries.length;
        toolEntries.set(event.callId, index);
        entries.push({
          key: `${event.seq}`,
          kind: 'tool',
          labelKey: 'theia.activity_tool_call',
          title: event.tool,
          detail: safeActivityJson(event.args),
          statusKey: 'theia.activity_running',
          tone: 'accent',
        });
        break;
      }
      case 'tool/result': {
        const pendingIndex = toolEntries.get(event.callId);
        const statusKey = event.isError ? 'theia.activity_error' : 'theia.activity_ok';
        const tone: TheiaActivityTone = event.isError ? 'danger' : 'success';
        if (event.isError) summary.errors += 1;
        if (pendingIndex !== undefined) {
          const pending = entries[pendingIndex];
          if (pending) {
            pending.detail = safeActivityJson(event.output);
            pending.statusKey = statusKey;
            pending.tone = tone;
            if (event.isError) pending.isError = true;
          }
        } else {
          entries.push({
            key: `${event.seq}`,
            kind: 'tool',
            labelKey: 'theia.activity_tool_result',
            title: event.tool,
            detail: safeActivityJson(event.output),
            statusKey,
            tone,
            ...(event.isError ? { isError: true } : {}),
          });
        }
        break;
      }
      case 'approval/asked': {
        summary.approvals += 1;
        const index = entries.length;
        approvalEntries.set(event.approvalId, index);
        entries.push({
          key: `${event.seq}`,
          kind: 'approval',
          labelKey: 'theia.activity_approval_asked',
          title: `${event.tool} · ${event.actionKind}: ${event.summary}`,
          detail: event.argsPreview,
          statusKey: 'theia.activity_awaiting_review',
          tone: 'warning',
          needsReview: true,
        });
        break;
      }
      case 'approval/decided': {
        const mapped = APPROVAL_DECISION[event.decision];
        const pendingIndex = approvalEntries.get(event.approvalId);
        if (pendingIndex !== undefined) {
          const pending = entries[pendingIndex];
          if (pending) {
            pending.statusKey = mapped.key;
            pending.tone = mapped.tone;
            pending.needsReview = false;
            if (mapped.error) {
              pending.isError = true;
              summary.errors += 1;
            }
            if (event.cached) pending.cached = true;
          }
        } else {
          entries.push({
            key: `${event.seq}`,
            kind: 'approval',
            labelKey: 'theia.activity_approval_decided',
            title: event.approvalId,
            statusKey: mapped.key,
            tone: mapped.tone,
            ...(mapped.error ? { isError: true } : {}),
          });
          if (mapped.error) summary.errors += 1;
        }
        break;
      }
      case 'receipt': {
        const status = RECEIPT_STATUS[event.status] ?? { key: 'theia.activity_receipt', tone: 'neutral' as const };
        if (status.error) summary.errors += 1;
        entries.push({
          key: `${event.seq}`,
          kind: 'receipt',
          labelKey: 'theia.activity_receipt',
          title: event.tool,
          detail: event.operationId,
          statusKey: status.key,
          tone: status.tone,
          ...(status.error ? { isError: true } : {}),
        });
        break;
      }
      default:
        break;
    }
  }
  summary.needsReview = entries.filter((entry) => entry.kind === 'approval' && entry.needsReview === true).length;
  summary.running = openTurns > 0;
  return { entries, summary };
}
