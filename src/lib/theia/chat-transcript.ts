// Flaxia Theia chat transcript: turns the session event log into compact
// role-labelled entries for the chat view. Tool calls pair with their result
// into one rounded card; approvals pair the request with its decision.

import type { TheiaSessionEvent } from './events.ts';
import type { TheiaApprovalDecision } from './types.ts';

export type TheiaTranscriptRole = 'user' | 'assistant' | 'tool' | 'approval';

export type TheiaTranscriptStatus = 'pending' | 'ok' | 'error';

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
  for (const event of events) {
    switch (event.type) {
      case 'user/message':
        entries.push({ key: `${event.seq}`, role: 'user', labelKey: 'theia.you', text: event.text });
        break;
      case 'assistant/message':
        if (event.text) {
          entries.push({ key: `${event.seq}`, role: 'assistant', labelKey: 'theia.assistant', text: event.text });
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
        if (pending) {
          pending.status = isError ? 'error' : 'ok';
          pending.detail = safeJson(event.output);
          if (isError) pending.isError = true;
        } else {
          entries.push({
            key: `${event.seq}`,
            role: 'tool',
            labelKey: 'theia.tool',
            text: event.tool,
            detail: safeJson(event.output),
            status: isError ? 'error' : 'ok',
            ...(isError ? { isError: true } : {}),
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
