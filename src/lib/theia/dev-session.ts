// Flaxia Theia Dev console session: owns the event log, approval gate and
// tool runtime for the Dev panel so Svelte stays presentation-only.
import { ApprovalGate, type ApprovalHandler } from './approvals.ts';
import { createRunCommandTool, THEIA_RUN_COMMAND_TOOL_NAME, type TheiaGuestExec } from './dev-tools.ts';
import { SessionLog, type TheiaSessionEvent } from './events.ts';
import { type TheiaToolExecutionResult, TheiaToolRuntime } from './tools.ts';

export interface TheiaDevSessionOptions {
  exec: TheiaGuestExec;
  onApproval: ApprovalHandler;
  sessionId?: string;
  now?: () => number;
}

export function formatTheiaSessionEvent(event: TheiaSessionEvent): string {
  switch (event.type) {
    case 'tool/call':
      return `#${event.seq} tool/call ${event.tool} (${event.callId})`;
    case 'tool/result':
      return `#${event.seq} tool/result ${event.tool} ${event.isError ? 'error' : 'ok'}`;
    case 'approval/asked':
      return `#${event.seq} approval/asked ${event.actionKind} ${event.summary}`;
    case 'approval/decided':
      return `#${event.seq} approval/decided ${event.decision}${event.cached ? ' (cached)' : ''}`;
    case 'receipt':
      return `#${event.seq} receipt ${event.operationId} ${event.status}`;
    case 'turn/start':
      return `#${event.seq} turn/start ${event.turnId}`;
    case 'turn/end':
      return `#${event.seq} turn/end ${event.turnId}${event.reason ? ` (${event.reason})` : ''}`;
    case 'user/message':
    case 'assistant/message':
      return `#${event.seq} ${event.type}`;
    case 'compaction/summary':
      return `#${event.seq} compaction/summary through=${event.throughSeq}`;
  }
}

export class TheiaDevSession {
  readonly events: SessionLog;
  readonly #tools: TheiaToolRuntime;
  readonly #now: () => number;
  #counter = 0;

  constructor(options: TheiaDevSessionOptions) {
    this.#now = options.now ?? Date.now;
    this.events = new SessionLog({ now: this.#now });
    const approvals = new ApprovalGate(options.onApproval);
    this.#tools = new TheiaToolRuntime({
      approvals,
      events: this.events,
      tools: [createRunCommandTool(options.exec)],
      sessionId: options.sessionId ?? 'theia-dev',
    });
  }

  async runCommand(command: string, timeoutMs = 30_000): Promise<TheiaToolExecutionResult> {
    this.#counter += 1;
    const operationId = `dev-${this.#now()}-${this.#counter}`;
    return this.#tools.execute({
      tool: THEIA_RUN_COMMAND_TOOL_NAME,
      args: { command, timeoutMs },
      operationId,
      callId: operationId,
    });
  }

  traceLines(): string[] {
    return this.events.events.map(formatTheiaSessionEvent);
  }
}
