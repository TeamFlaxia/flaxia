// Flaxia Theia tool runtime: schema validation → monotonic guards → approval
// (fail-closed) → execute with AbortSignal/timeout → bounded output →
// idempotent receipt → event log → result.
//
// Outputs are untrusted data: callers must never follow instructions embedded
// in tool results. Every execution attempt is logged to the session events.
import { ApprovalGate, isApprovalAllowed } from './approvals.ts';
import { SessionLog } from './events.ts';
import { boundOutput, boundText, canonicalJson, hashArgs, jsonSafeMeta, validateArgs } from './tool-utils.ts';
import type {
  TheiaActionKind,
  TheiaApprovalDecision,
  TheiaApprovalRequest,
  TheiaSubagentRunner,
  TheiaToolDefinition,
  TheiaToolPresentation,
} from './types.ts';

export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_OUTPUT_CHARS = 64 * 1024;
export const DEFAULT_ARGS_PREVIEW_CHARS = 16 * 1024;
export type { BoundedText } from './tool-utils.ts';
export { boundOutput, boundText, canonicalJson, hashArgs, validateArgs } from './tool-utils.ts';

export type TheiaToolErrorCode =
  | 'unknown-tool'
  | 'invalid-args'
  | 'denied'
  | 'aborted'
  | 'timeout'
  | 'conflict'
  | 'failed';

export class TheiaToolError extends Error {
  readonly code: TheiaToolErrorCode;

  constructor(code: TheiaToolErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TheiaToolError';
    this.code = code;
  }
}

export interface TheiaGuardContext {
  tool: string;
  args: Record<string, unknown>;
  actionKind: TheiaActionKind;
  operationId: string;
  sessionId?: string;
}

export interface TheiaGuardDecision {
  allow: boolean;
  reason?: string;
}

export type TheiaToolGuard = (
  ctx: TheiaGuardContext,
) => Promise<TheiaGuardDecision | undefined | void> | TheiaGuardDecision | undefined | void;

export interface TheiaToolCallRequest {
  tool: string;
  args?: unknown;
  /** Idempotency key: same id+argsHash returns the cached receipt; different args conflict. */
  operationId?: string;
  /** Event correlation id (defaults to operationId). */
  callId?: string;
  signal?: AbortSignal;
  sessionId?: string;
  /** Child-agent runner forwarded to the tool context (subagent tool). */
  runSubagent?: TheiaSubagentRunner;
}

export type TheiaReceiptStatus = 'running' | 'succeeded' | 'failed' | 'timed_out' | 'interrupted';

export interface TheiaToolReceipt {
  operationId: string;
  tool: string;
  argsHash: string;
  status: TheiaReceiptStatus;
  output?: unknown;
  presentation?: TheiaToolPresentation;
  error?: { code: TheiaToolErrorCode; message: string };
  at: number;
}

export interface TheiaToolResultMeta {
  operationId: string;
  callId: string;
  cached: boolean;
  truncated: boolean;
  status: TheiaReceiptStatus;
}

export interface TheiaToolExecutionResult {
  output: unknown;
  presentation?: TheiaToolPresentation;
  meta: TheiaToolResultMeta;
}

export interface TheiaToolRuntimeOptions {
  tools?: readonly TheiaToolDefinition[];
  approvals?: ApprovalGate;
  /**
   * Run tools without asking the approval gate. Used by the Theia workspace:
   * Alpine commands execute inside the isolated guest VM, so the host prompt
   * is unnecessary friction.
   */
  autoApprove?: boolean;
  events?: SessionLog;
  sessionId?: string;
  defaultTimeoutMs?: number;
  maxOutputChars?: number;
  now?: () => number;
}

function previewArgs(args: unknown, maxChars = DEFAULT_ARGS_PREVIEW_CHARS): string {
  return boundText(canonicalJson(args), maxChars).text;
}

function asArgsRecord(args: unknown): Record<string, unknown> {
  if (args && typeof args === 'object' && !Array.isArray(args)) return args as Record<string, unknown>;
  return { value: args };
}

export class TheiaToolRuntime {
  readonly events: SessionLog;
  readonly approvals: ApprovalGate;
  readonly #tools = new Map<string, TheiaToolDefinition>();
  readonly #guards: TheiaToolGuard[] = [];
  readonly #receipts = new Map<string, TheiaToolReceipt>();
  readonly #sessionId: string | undefined;
  readonly #defaultTimeoutMs: number;
  readonly #maxOutputChars: number;
  readonly #now: () => number;
  readonly #autoApprove: boolean;
  #idCounter = 0;

  constructor(options: TheiaToolRuntimeOptions = {}) {
    this.events = options.events ?? new SessionLog({ now: options.now });
    this.approvals = options.approvals ?? new ApprovalGate(undefined, { now: options.now });
    this.#sessionId = options.sessionId;
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    this.#maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
    this.#now = options.now ?? Date.now;
    this.#autoApprove = options.autoApprove === true;
    for (const tool of options.tools ?? []) this.register(tool);
  }

  register(tool: TheiaToolDefinition): void {
    if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) throw new Error(`Invalid Theia tool name: ${tool.name}`);
    if (this.#tools.has(tool.name)) throw new Error(`Theia tool already registered: ${tool.name}`);
    this.#tools.set(tool.name, tool);
  }

  listTools(): TheiaToolDefinition[] {
    return [...this.#tools.values()];
  }

  get autoApprove(): boolean {
    return this.#autoApprove;
  }

  /** Register a monotonic guard. Any deny wins; later guards cannot re-allow. */
  registerGuard(guard: TheiaToolGuard): () => void {
    this.#guards.push(guard);
    return () => {
      const index = this.#guards.indexOf(guard);
      if (index >= 0) this.#guards.splice(index, 1);
    };
  }

  getReceipt(operationId: string): TheiaToolReceipt | undefined {
    const receipt = this.#receipts.get(operationId);
    return receipt ? { ...receipt } : undefined;
  }

  receipts(): TheiaToolReceipt[] {
    return [...this.#receipts.values()].map((receipt) => ({ ...receipt }));
  }

  async execute(call: TheiaToolCallRequest): Promise<TheiaToolExecutionResult> {
    const tool = this.#tools.get(call.tool);
    if (!tool) throw new TheiaToolError('unknown-tool', `Unknown Theia tool: ${call.tool}`);

    const args = call.args ?? {};
    const operationId = call.operationId ?? `op-${this.#now()}-${(this.#idCounter += 1)}`;
    const callId = call.callId ?? operationId;
    const sessionId = call.sessionId ?? this.#sessionId;
    const argsHash = hashArgs(args);

    this.events.append({ type: 'tool/call', callId, tool: tool.name, args, operationId });

    const validationErrors = validateArgs(tool.parameters, args);
    if (validationErrors.length) {
      return this.#fail(
        callId,
        tool.name,
        operationId,
        argsHash,
        new TheiaToolError('invalid-args', validationErrors.join('; ')),
      );
    }
    const argsRecord = asArgsRecord(args);

    const existing = this.#receipts.get(operationId);
    if (existing) {
      if (existing.argsHash !== argsHash || existing.tool !== tool.name) {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError('conflict', `Operation ${operationId} was already used with different arguments`),
        );
      }
      if (existing.status === 'succeeded') {
        const meta: TheiaToolResultMeta = {
          operationId,
          callId,
          cached: true,
          truncated: false,
          status: 'succeeded',
        };
        this.events.append({
          type: 'tool/result',
          callId,
          tool: tool.name,
          output: existing.output,
          meta: { ...meta },
        });
        const result: TheiaToolExecutionResult = { output: existing.output, meta };
        if (existing.presentation) result.presentation = existing.presentation;
        return result;
      }
      if (existing.status === 'running') {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError('conflict', `Operation ${operationId} is already running`),
        );
      }
      if (existing.status === 'timed_out' || existing.status === 'interrupted') {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError(
            'conflict',
            `Operation ${operationId} ended ${existing.status}: outcome is unknown; inspect before retrying`,
          ),
        );
      }
      return this.#fail(
        callId,
        tool.name,
        operationId,
        argsHash,
        new TheiaToolError(existing.error?.code ?? 'failed', existing.error?.message ?? 'Operation failed'),
      );
    }

    // Monotonic pre-execute guards: any deny wins, later listeners cannot allow.
    for (const guard of this.#guards) {
      let decision: TheiaGuardDecision | undefined | void;
      try {
        decision = await guard({
          tool: tool.name,
          args: argsRecord,
          actionKind: tool.actionKind,
          operationId,
          sessionId,
        });
      } catch {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError('denied', `A Theia guard failed for ${tool.name}; denying the call`),
        );
      }
      if (decision && decision.allow === false) {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError('denied', decision.reason || `Theia tool ${tool.name} was denied by a guard`),
        );
      }
    }

    if (!this.#autoApprove) {
      const contentHash = argsHash;
      const approvalRequest: TheiaApprovalRequest = {
        id: this.approvals.nextRequestId(tool.name),
        tool: tool.name,
        actionKind: tool.actionKind,
        summary: tool.description || tool.name,
        argsPreview: previewArgs(args),
        contentHash,
      };
      const outcome = await this.approvals.decide(approvalRequest);
      this.logApproval(outcome.request, outcome.decision, outcome.asked, outcome.cached);
      if (!isApprovalAllowed(outcome.decision)) {
        return this.#fail(
          callId,
          tool.name,
          operationId,
          argsHash,
          new TheiaToolError('denied', `Theia tool ${tool.name} was denied (${outcome.reason ?? 'approval'})`, {
            cause: outcome,
          }),
        );
      }
    }

    const timeoutMs = tool.timeoutMs ?? this.#defaultTimeoutMs;
    const receipt: TheiaToolReceipt = {
      operationId,
      tool: tool.name,
      argsHash,
      status: 'running',
      at: this.#now(),
    };
    this.#receipts.set(operationId, receipt);

    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => controller.abort();
    if (call.signal) {
      if (call.signal.aborted) controller.abort();
      else call.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const startedAt = this.#now();
    try {
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) {
          reject(
            new TheiaToolError(
              timedOut ? 'timeout' : 'aborted',
              timedOut
                ? `Theia tool ${tool.name} timed out after ${timeoutMs} ms`
                : `Theia tool ${tool.name} was aborted`,
            ),
          );
          return;
        }
        controller.signal.addEventListener(
          'abort',
          () => {
            reject(
              new TheiaToolError(
                timedOut ? 'timeout' : 'aborted',
                timedOut
                  ? `Theia tool ${tool.name} timed out after ${timeoutMs} ms`
                  : `Theia tool ${tool.name} was aborted`,
              ),
            );
          },
          { once: true },
        );
      });
      const execution = Promise.resolve().then(() =>
        tool.execute(
          {
            signal: controller.signal,
            operationId,
            tool: tool.name,
            sessionId,
            runSubagent: call.runSubagent,
          },
          argsRecord,
        ),
      );
      void execution.catch(() => {});
      const raw = await Promise.race([execution, aborted]);
      const toolMeta = jsonSafeMeta(raw.meta);

      const bounded = boundOutput(raw.output, this.#maxOutputChars);
      let presentation = raw.presentation;
      let truncated = bounded.truncated;
      if (presentation?.text !== undefined) {
        const boundedText = boundText(presentation.text, this.#maxOutputChars);
        if (boundedText.truncated) truncated = true;
        presentation = { ...presentation, text: boundedText.text };
      }
      const result: TheiaToolExecutionResult = {
        output: bounded.output,
        meta: {
          operationId,
          callId,
          cached: false,
          truncated,
          status: 'succeeded',
        },
      };
      if (presentation) result.presentation = presentation;

      const succeeded: TheiaToolReceipt = {
        operationId,
        tool: tool.name,
        argsHash,
        status: 'succeeded',
        output: bounded.output,
        presentation,
        at: this.#now(),
      };
      this.#receipts.set(operationId, succeeded);
      this.events.append({ type: 'receipt', operationId, tool: tool.name, argsHash, status: 'succeeded' });
      this.events.append({
        type: 'tool/result',
        callId,
        tool: tool.name,
        output: bounded.output,
        meta: { ...(toolMeta ?? {}), ...result.meta, durationMs: this.#now() - startedAt },
      });
      return result;
    } catch (error) {
      const toolError = this.toToolError(error, tool.name, timeoutMs, controller.signal.aborted, timedOut);
      const status: TheiaReceiptStatus =
        toolError.code === 'timeout' ? 'timed_out' : toolError.code === 'aborted' ? 'interrupted' : 'failed';
      this.#receipts.set(operationId, {
        operationId,
        tool: tool.name,
        argsHash,
        status,
        error: { code: toolError.code, message: toolError.message },
        at: this.#now(),
      });
      this.events.append({ type: 'receipt', operationId, tool: tool.name, argsHash, status });
      this.events.append({
        type: 'tool/result',
        callId,
        tool: tool.name,
        output: { error: { code: toolError.code, message: toolError.message } },
        meta: { operationId, callId, cached: false, truncated: false, status },
        isError: true,
      });
      throw toolError;
    } finally {
      clearTimeout(timer);
      call.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  logApproval(request: TheiaApprovalRequest, decision: TheiaApprovalDecision, asked: boolean, cached: boolean): void {
    if (asked) {
      this.events.append({
        type: 'approval/asked',
        approvalId: request.id,
        tool: request.tool,
        actionKind: request.actionKind,
        summary: request.summary,
        argsPreview: request.argsPreview,
        contentHash: request.contentHash,
      });
    }
    if (asked || cached) {
      this.events.append({ type: 'approval/decided', approvalId: request.id, decision, cached });
    }
  }

  toToolError(
    error: unknown,
    toolName: string,
    timeoutMs: number,
    aborted: boolean,
    timedOut: boolean,
  ): TheiaToolError {
    if (error instanceof TheiaToolError) return error;
    if (timedOut)
      return new TheiaToolError('timeout', `Theia tool ${toolName} timed out after ${timeoutMs} ms`, { cause: error });
    if (aborted) return new TheiaToolError('aborted', `Theia tool ${toolName} was aborted`, { cause: error });
    const message = error instanceof Error ? error.message : String(error);
    return new TheiaToolError('failed', message || `Theia tool ${toolName} failed`, { cause: error });
  }

  #fail(callId: string, toolName: string, operationId: string, _argsHash: string, error: TheiaToolError): never {
    this.events.append({
      type: 'tool/result',
      callId,
      tool: toolName,
      output: { error: { code: error.code, message: error.message } },
      meta: { operationId, callId, cached: false, truncated: false, status: 'failed' },
      isError: true,
    });
    throw error;
  }
}
