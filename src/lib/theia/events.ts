// Flaxia Theia event-sourced session log.
//
// Append-only typed events: "model-visible ⟺ logged". History is re-derived
// with deriveMessages(); snapshots carry a format version so stored sessions
// can migrate later.
import { applyCompaction } from './compaction.ts';
import type { TheiaActionKind, TheiaApprovalDecision, TheiaToolCall, TheiaUsage } from './types.ts';

export const THEIA_SESSION_FORMAT_VERSION = 1;

export interface TheiaSessionEventBase {
  seq: number;
  at: number;
}

export interface TheiaTurnStartEvent extends TheiaSessionEventBase {
  type: 'turn/start';
  turnId: string;
}

export interface TheiaUserMessageEvent extends TheiaSessionEventBase {
  type: 'user/message';
  text: string;
}

export interface TheiaAssistantMessageEvent extends TheiaSessionEventBase {
  type: 'assistant/message';
  text: string;
  usage?: TheiaUsage;
  /** Tool calls the model emitted in this assistant message (format v1 optional field). */
  toolCalls?: TheiaToolCall[];
}

export interface TheiaToolCallEvent extends TheiaSessionEventBase {
  type: 'tool/call';
  callId: string;
  tool: string;
  args: unknown;
  operationId?: string;
}

export interface TheiaToolResultEvent extends TheiaSessionEventBase {
  type: 'tool/result';
  callId: string;
  tool: string;
  output: unknown;
  meta?: Record<string, unknown>;
  isError?: boolean;
}

export interface TheiaApprovalAskedEvent extends TheiaSessionEventBase {
  type: 'approval/asked';
  approvalId: string;
  tool: string;
  actionKind: TheiaActionKind;
  summary: string;
  argsPreview: string;
  contentHash: string;
}

export interface TheiaApprovalDecidedEvent extends TheiaSessionEventBase {
  type: 'approval/decided';
  approvalId: string;
  decision: TheiaApprovalDecision;
  cached?: boolean;
}

export interface TheiaReceiptEvent extends TheiaSessionEventBase {
  type: 'receipt';
  operationId: string;
  tool: string;
  argsHash: string;
  status: 'running' | 'succeeded' | 'failed' | 'timed_out' | 'interrupted';
}

export interface TheiaTurnEndEvent extends TheiaSessionEventBase {
  type: 'turn/end';
  turnId: string;
  reason?: string;
}

export interface TheiaCompactionSummaryEvent extends TheiaSessionEventBase {
  type: 'compaction/summary';
  summary: string;
  /** Events with seq <= throughSeq are represented by this summary, not replayed. */
  throughSeq: number;
  /** First event seq covered by the summary (source range, informational). */
  fromSeq?: number;
  /** Number of events covered by the summary (informational). */
  sourceEvents?: number;
}

export type TheiaSessionEvent =
  | TheiaTurnStartEvent
  | TheiaUserMessageEvent
  | TheiaAssistantMessageEvent
  | TheiaToolCallEvent
  | TheiaToolResultEvent
  | TheiaApprovalAskedEvent
  | TheiaApprovalDecidedEvent
  | TheiaReceiptEvent
  | TheiaTurnEndEvent
  | TheiaCompactionSummaryEvent;

type WithoutSeq<T> = T extends unknown ? Omit<T, 'seq' | 'at'> & { at?: number } : never;

export type TheiaSessionEventInput = WithoutSeq<TheiaSessionEvent>;

export interface TheiaSessionSnapshot {
  formatVersion: number;
  events: TheiaSessionEvent[];
}

export interface TheiaDerivedAssistantMessage {
  role: 'assistant';
  content: string;
  usage?: TheiaUsage;
  toolCalls?: TheiaToolCall[];
}

export interface TheiaDerivedToolMessage {
  role: 'tool';
  callId: string;
  tool: string;
  args?: unknown;
  output: unknown;
  meta?: Record<string, unknown>;
  isError?: boolean;
}

export interface TheiaDerivedSystemMessage {
  role: 'system';
  content: string;
}

export type TheiaDerivedMessage =
  | TheiaDerivedSystemMessage
  | { role: 'user'; content: string }
  | TheiaDerivedAssistantMessage
  | TheiaDerivedToolMessage;

export interface SessionLogOptions {
  now?: () => number;
}

export class SessionLog {
  readonly #events: TheiaSessionEvent[] = [];
  readonly #now: () => number;
  #seq = 0;

  constructor(options: SessionLogOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  get formatVersion(): number {
    return THEIA_SESSION_FORMAT_VERSION;
  }

  get seq(): number {
    return this.#seq;
  }

  /** A read copy of the append-only event log. */
  get events(): TheiaSessionEvent[] {
    return this.#events.slice();
  }

  /** Append one event; seq is assigned monotonically by the log. */
  append(input: TheiaSessionEventInput): TheiaSessionEvent {
    this.#seq += 1;
    const event = {
      ...input,
      seq: this.#seq,
      at: input.at ?? this.#now(),
    } as TheiaSessionEvent;
    this.#events.push(event);
    return event;
  }

  /** Derive model-visible messages from the event log. */
  deriveMessages(): TheiaDerivedMessage[] {
    let latestCompaction: TheiaCompactionSummaryEvent | null = null;
    for (const event of this.#events) {
      if (event.type === 'compaction/summary') latestCompaction = event;
    }
    const compactedThrough = latestCompaction ? latestCompaction.throughSeq : null;
    const messages: TheiaDerivedMessage[] = latestCompaction ? applyCompaction(latestCompaction.summary) : [];
    const calls = new Map<string, { tool: string; args: unknown }>();
    const loggedCallIds = new Set<string>();
    for (const event of this.#events) {
      if (compactedThrough !== null && event.seq <= compactedThrough) continue;
      switch (event.type) {
        case 'compaction/summary':
          break;
        case 'user/message':
          messages.push({ role: 'user', content: event.text });
          break;
        case 'assistant/message': {
          const message: TheiaDerivedAssistantMessage = { role: 'assistant', content: event.text };
          if (event.usage) message.usage = { ...event.usage };
          if (event.toolCalls?.length) {
            message.toolCalls = event.toolCalls.map((call) => ({ ...call }));
            for (const call of event.toolCalls) loggedCallIds.add(call.callId);
          }
          messages.push(message);
          break;
        }
        case 'tool/call': {
          calls.set(event.callId, { tool: event.tool, args: event.args });
          // When the assistant message already carries this tool call, it is
          // already model-visible: do not emit a duplicate synthetic message.
          if (!loggedCallIds.has(event.callId)) {
            messages.push({
              role: 'assistant',
              content: '',
              toolCalls: [{ callId: event.callId, tool: event.tool, args: event.args, operationId: event.operationId }],
            });
          }
          break;
        }
        case 'tool/result': {
          const call = calls.get(event.callId);
          const message: TheiaDerivedToolMessage = {
            role: 'tool',
            callId: event.callId,
            tool: event.tool ?? call?.tool ?? 'unknown',
            output: event.output,
          };
          if (call) {
            message.tool = call.tool;
            message.args = call.args;
          }
          if (event.meta) message.meta = { ...event.meta };
          if (event.isError !== undefined) message.isError = event.isError;
          messages.push(message);
          break;
        }
        default:
          break;
      }
    }
    return messages;
  }

  toSnapshot(): TheiaSessionSnapshot {
    return {
      formatVersion: THEIA_SESSION_FORMAT_VERSION,
      events: this.#events.map((event) => ({ ...event })),
    };
  }

  /** Restore a snapshot; rejects unknown format versions or non-monotonic seq. */
  static fromSnapshot(snapshot: unknown, options: SessionLogOptions = {}): SessionLog {
    if (!snapshot || typeof snapshot !== 'object') throw new Error('Invalid Theia session snapshot');
    const record = snapshot as Record<string, unknown>;
    if (record.formatVersion !== THEIA_SESSION_FORMAT_VERSION) {
      throw new Error(
        `Unsupported Theia session format version: ${String(record.formatVersion)} (expected ${THEIA_SESSION_FORMAT_VERSION})`,
      );
    }
    if (!Array.isArray(record.events)) throw new Error('Invalid Theia session snapshot: events must be an array');
    const log = new SessionLog(options);
    let lastSeq = 0;
    for (const raw of record.events) {
      if (!raw || typeof raw !== 'object') throw new Error('Invalid Theia session event in snapshot');
      const event = raw as TheiaSessionEvent;
      if (typeof event.type !== 'string') throw new Error('Invalid Theia session event in snapshot: missing type');
      if (typeof event.seq !== 'number' || !Number.isInteger(event.seq) || event.seq <= lastSeq) {
        throw new Error(`Invalid Theia session event sequence: ${String(event.seq)}`);
      }
      if (typeof event.at !== 'number') throw new Error('Invalid Theia session event in snapshot: missing timestamp');
      if (event.type === 'compaction/summary') {
        const compaction = event as TheiaCompactionSummaryEvent;
        if (typeof compaction.summary !== 'string') {
          throw new Error('Invalid Theia compaction event in snapshot: summary must be a string');
        }
        if (
          !Number.isInteger(compaction.throughSeq) ||
          compaction.throughSeq < 0 ||
          compaction.throughSeq >= event.seq
        ) {
          throw new Error(`Invalid Theia compaction event in snapshot: throughSeq ${String(compaction.throughSeq)}`);
        }
        if (
          compaction.fromSeq !== undefined &&
          (!Number.isInteger(compaction.fromSeq) ||
            compaction.fromSeq < 0 ||
            compaction.fromSeq > compaction.throughSeq)
        ) {
          throw new Error(`Invalid Theia compaction event in snapshot: fromSeq ${String(compaction.fromSeq)}`);
        }
        if (
          compaction.sourceEvents !== undefined &&
          (!Number.isInteger(compaction.sourceEvents) || compaction.sourceEvents < 0)
        ) {
          throw new Error(
            `Invalid Theia compaction event in snapshot: sourceEvents ${String(compaction.sourceEvents)}`,
          );
        }
      }
      log.#events.push({ ...event });
      log.#seq = event.seq;
      lastSeq = event.seq;
    }
    return log;
  }
}
