// Flaxia Theia approvals: fail-closed, monotonic by action kind.
//
// Read-only actions never ask. Action kinds that write outside the guest or
// touch credentials/security always ask and are never cached, even when the
// handler answers allow-always. Conversation/always answers cache only for
// the same tool/actionKind/content hash.
import type { TheiaActionKind, TheiaApprovalDecision, TheiaApprovalRequest } from './types.ts';

export const ALWAYS_ASK_KINDS: readonly TheiaActionKind[] = Object.freeze([
  'delete',
  'send',
  'share',
  'post',
  'pay',
  'credential',
  'security',
]);

export function isAlwaysAskKind(kind: TheiaActionKind): boolean {
  return ALWAYS_ASK_KINDS.includes(kind);
}

export type ApprovalHandler = (
  request: TheiaApprovalRequest,
) => Promise<TheiaApprovalDecision | undefined> | TheiaApprovalDecision | undefined;

export interface TheiaApprovalOutcome {
  request: TheiaApprovalRequest;
  decision: TheiaApprovalDecision;
  /** True when the handler was consulted for this call. */
  asked: boolean;
  /** True when the answer came from a cache (handler not consulted). */
  cached: boolean;
  reason?: string;
}

export interface TheiaApprovalAuditEntry {
  at: number;
  request: TheiaApprovalRequest;
  decision: TheiaApprovalDecision;
  asked: boolean;
  cached: boolean;
  reason?: string;
}

export interface ApprovalGateOptions {
  now?: () => number;
}

export function isApprovalAllowed(decision: TheiaApprovalDecision): boolean {
  return decision === 'allow-once' || decision === 'allow-conversation' || decision === 'allow-always';
}

function cacheKey(request: TheiaApprovalRequest): string {
  return `${request.tool}:${request.actionKind}:${request.contentHash}`;
}

export class ApprovalGate {
  readonly #handler: ApprovalHandler | undefined;
  readonly #now: () => number;
  readonly #conversationCache = new Set<string>();
  readonly #alwaysCache = new Set<string>();
  readonly #audit: TheiaApprovalAuditEntry[] = [];
  #counter = 0;

  constructor(handler?: ApprovalHandler, options: ApprovalGateOptions = {}) {
    this.#handler = handler;
    this.#now = options.now ?? Date.now;
  }

  /** Audit-friendly record of every decision. */
  get audit(): TheiaApprovalAuditEntry[] {
    return this.#audit.map((entry) => ({ ...entry, request: { ...entry.request } }));
  }

  /** Forget conversation-scoped approvals (e.g. a new conversation). */
  resetConversation(): void {
    this.#conversationCache.clear();
  }

  /** Forget every cached approval. */
  resetAll(): void {
    this.#conversationCache.clear();
    this.#alwaysCache.clear();
  }

  async decide(request: TheiaApprovalRequest): Promise<TheiaApprovalOutcome> {
    if (request.actionKind === 'read') {
      return this.#record(request, 'allow-once', false, false, 'read-only');
    }

    const key = cacheKey(request);
    const alwaysAsk = isAlwaysAskKind(request.actionKind);

    if (!alwaysAsk) {
      if (this.#alwaysCache.has(key)) {
        return this.#record(request, 'allow-always', false, true, 'cached-always');
      }
      if (this.#conversationCache.has(key)) {
        return this.#record(request, 'allow-conversation', false, true, 'cached-conversation');
      }
    }

    if (!this.#handler) {
      return this.#record(request, 'deny', false, false, 'no-handler');
    }

    let answer: TheiaApprovalDecision | undefined;
    try {
      answer = await this.#handler(request);
    } catch {
      return this.#record(request, 'deny', true, false, 'handler-error');
    }
    if (!answer) {
      return this.#record(request, 'deny', true, false, 'handler-undefined');
    }

    if (alwaysAsk) {
      // Always-ask kinds are never cached; allow-conversation/allow-always
      // collapse to a single-call allow for audit honesty.
      const decision: TheiaApprovalDecision =
        answer === 'allow-conversation' || answer === 'allow-always' ? 'allow-once' : answer;
      return this.#record(request, decision, true, false, 'always-ask');
    }

    if (answer === 'allow-always') this.#alwaysCache.add(key);
    else if (answer === 'allow-conversation') this.#conversationCache.add(key);
    return this.#record(request, answer, true, false, 'handler');
  }

  /** Make a fresh approval request id for callers that need one. */
  nextRequestId(tool: string): string {
    this.#counter += 1;
    return `${tool}-approval-${this.#counter}`;
  }

  #record(
    request: TheiaApprovalRequest,
    decision: TheiaApprovalDecision,
    asked: boolean,
    cached: boolean,
    reason?: string,
  ): TheiaApprovalOutcome {
    const outcome: TheiaApprovalOutcome = { request, decision, asked, cached };
    if (reason) outcome.reason = reason;
    this.#audit.push({ at: this.#now(), request: { ...request }, decision, asked, cached, reason });
    return outcome;
  }
}
