// Theia Dev plugin: run_command validation, guest exec mapping and approval.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalGate } from '../src/lib/theia/approvals.ts';
import {
  createRunCommandTool,
  THEIA_RUN_COMMAND_MAX_BYTES,
  THEIA_RUN_COMMAND_MAX_TIMEOUT_MS,
  THEIA_RUN_COMMAND_TOOL_NAME,
  type TheiaGuestExec,
} from '../src/lib/theia/dev-tools.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import { TheiaToolError, TheiaToolRuntime } from '../src/lib/theia/tools.ts';

async function directContext(signal = new AbortController().signal) {
  return { signal, operationId: 'op-direct', tool: THEIA_RUN_COMMAND_TOOL_NAME };
}

describe('createRunCommandTool', () => {
  it('declares the run_command tool metadata', () => {
    const tool = createRunCommandTool(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    assert.equal(tool.name, THEIA_RUN_COMMAND_TOOL_NAME);
    assert.equal(tool.actionKind, 'execute');
    assert.match(tool.description, /untrusted/i);
    assert.deepEqual(tool.parameters.required, ['command']);
  });

  it('maps guest output into output and presentation', async () => {
    let seen: { command: string; timeoutMs: number; aborted: boolean } | null = null;
    const exec: TheiaGuestExec = async (command, options) => {
      seen = { command, timeoutMs: options.timeoutMs, aborted: Boolean(options.signal) };
      return { exitCode: 3, stdout: 'hello', stderr: 'warn', timedOut: false };
    };
    const tool = createRunCommandTool(exec);
    const result = await tool.execute(await directContext(), { command: 'echo hello', timeoutMs: 1500 });
    assert.deepEqual(seen, { command: 'echo hello', timeoutMs: 1500, aborted: true });
    assert.deepEqual(result.output, {
      exitCode: 3,
      stdout: 'hello',
      stderr: 'warn',
      timedOut: false,
      untrusted: true,
    });
    assert.equal(result.presentation?.kind, 'command');
    assert.equal(result.presentation?.exitCode, 3);
    assert.match(result.presentation?.text ?? '', /hello/);
    assert.match(result.presentation?.text ?? '', /warn/);
    assert.match(result.presentation?.text ?? '', /exit code: 3/);
  });

  it('rejects empty, oversized and invalid-timeout commands', async () => {
    const tool = createRunCommandTool(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const ctx = await directContext();
    for (const args of [
      { command: '' },
      { command: '   ' },
      { command: 'x'.repeat(THEIA_RUN_COMMAND_MAX_BYTES + 1) },
      { command: 'ls', timeoutMs: THEIA_RUN_COMMAND_MAX_TIMEOUT_MS + 1 },
      { command: 'ls', timeoutMs: 0 },
      { command: 'ls', timeoutMs: 1.5 },
    ]) {
      await assert.rejects(
        tool.execute(ctx, args),
        (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
      );
    }
  });

  it('turns a guest timedOut result into a timeout error', async () => {
    const tool = createRunCommandTool(async () => ({ exitCode: 124, stdout: '', stderr: '', timedOut: true }));
    await assert.rejects(
      tool.execute(await directContext(), { command: 'sleep 60' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'timeout',
    );
  });

  it('runs through the tool runtime only after explicit approval', async () => {
    let execCalls = 0;
    const exec: TheiaGuestExec = async (command) => {
      execCalls += 1;
      return { exitCode: 0, stdout: `ran ${command}`, stderr: '' };
    };
    const events = new SessionLog({ now: () => 1 });
    const denied = new TheiaToolRuntime({
      events,
      tools: [createRunCommandTool(exec)],
    });
    await assert.rejects(
      denied.execute({ tool: THEIA_RUN_COMMAND_TOOL_NAME, args: { command: 'echo hi' }, operationId: 'op-deny' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'denied',
    );
    assert.equal(execCalls, 0);

    const allowed = new TheiaToolRuntime({
      approvals: new ApprovalGate(() => 'allow-once'),
      events: new SessionLog({ now: () => 1 }),
      tools: [createRunCommandTool(exec)],
    });
    const result = await allowed.execute({
      tool: THEIA_RUN_COMMAND_TOOL_NAME,
      args: { command: 'echo hi' },
      operationId: 'op-allow',
    });
    assert.equal(execCalls, 1);
    assert.equal(result.meta.status, 'succeeded');
    assert.equal(result.output && typeof result.output === 'object' && 'exitCode' in result.output, true);
    assert.match(result.presentation?.text ?? '', /ran echo hi/);
  });
});
