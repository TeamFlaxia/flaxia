// Theia tool runtime: validation, monotonic guards, approvals, timeout/abort,
// bounded output, idempotent receipts and event logging.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalGate } from '../src/lib/theia/approvals.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import {
  boundOutput,
  boundText,
  canonicalJson,
  hashArgs,
  TheiaToolError,
  TheiaToolRuntime,
  validateArgs,
} from '../src/lib/theia/tools.ts';
import type { TheiaToolDefinition } from '../src/lib/theia/types.ts';

function echoTool(overrides: Partial<TheiaToolDefinition> = {}): TheiaToolDefinition {
  return {
    name: 'echo',
    description: 'Echo text',
    actionKind: 'read',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    async execute(ctx, args) {
      return {
        output: { text: args.text, aborted: ctx.signal.aborted },
        presentation: { kind: 'text', text: String(args.text) },
      };
    },
    ...overrides,
  };
}

describe('argument validation and hashing helpers', () => {
  it('validates required fields and basic JSON types', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        name: { type: 'string' as const },
        count: { type: 'integer' as const },
        nested: {
          type: 'object' as const,
          properties: { flag: { type: 'boolean' as const } },
          required: ['flag'],
        },
        list: { type: 'array' as const, items: { type: 'string' as const } },
        mode: { type: 'string' as const, enum: ['a', 'b'] },
      },
      required: ['name'],
    };
    assert.deepEqual(validateArgs(schema, { name: 'x' }), []);
    assert.deepEqual(validateArgs(schema, {}), ['args.name is required']);
    assert.deepEqual(validateArgs(schema, { name: 'x', count: 1.5 }), ['args.count must be integer']);
    assert.deepEqual(validateArgs(schema, { name: 'x', count: 2 }), []);
    assert.deepEqual(validateArgs(schema, { name: 'x', nested: {} }), ['args.nested.flag is required']);
    assert.deepEqual(validateArgs(schema, { name: 'x', nested: { flag: 'no' } }), ['args.nested.flag must be boolean']);
    assert.deepEqual(validateArgs(schema, { name: 'x', list: ['a', 2] }), ['args.list[1] must be string']);
    assert.deepEqual(validateArgs(schema, { name: 'x', mode: 'c' }), ['args.mode must be one of "a", "b"']);
    assert.deepEqual(validateArgs(schema, 'nope'), ['args must be object']);
  });

  it('produces canonical JSON and stable argument hashes', () => {
    assert.equal(canonicalJson({ b: 1, a: 2, c: undefined }), '{"a":2,"b":1}');
    assert.equal(canonicalJson([3, { z: 1, a: 2 }]), '[3,{"a":2,"z":1}]');
    assert.equal(hashArgs({ a: 1, b: 2 }), hashArgs({ b: 2, a: 1 }));
    assert.notEqual(hashArgs({ a: 1 }), hashArgs({ a: 2 }));
    assert.match(hashArgs({ a: 1 }), /^[0-9a-f]{16}$/);
  });

  it('bounds text and structured output with a truncation note', () => {
    const text = boundText('abcdefghij', 20);
    assert.equal(text.truncated, false);
    const long = boundText('abcdefghij'.repeat(10), 20);
    assert.equal(long.truncated, true);
    assert.ok(long.text.includes('[truncated]'));
    assert.ok(long.text.length <= 20);
    const tiny = boundText('abcdefghij', 5);
    assert.equal(tiny.truncated, true);
    assert.ok(tiny.text.length <= 5);
    const bounded = boundOutput({ big: 'x'.repeat(100) }, 30);
    assert.equal(bounded.truncated, true);
    assert.equal(typeof bounded.output, 'string');
    assert.ok((bounded.output as string).length <= 30);
  });
});

describe('TheiaToolRuntime pipeline', () => {
  it('rejects unknown tools and invalid arguments without executing', async () => {
    let executed = 0;
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      tools: [
        echoTool({
          async execute() {
            executed += 1;
            return { output: 'x' };
          },
        }),
      ],
    });
    await assert.rejects(
      runtime.execute({ tool: 'missing', args: {} }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'unknown-tool',
    );
    await assert.rejects(
      runtime.execute({ tool: 'echo', args: {}, operationId: 'op-bad' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
    );
    assert.equal(executed, 0);
    assert.deepEqual(
      runtime.events.events.map((event) => event.type),
      ['tool/call', 'tool/result'],
    );
    const resultEvent = runtime.events.events[1];
    assert.equal(resultEvent.type, 'tool/result');
    if (resultEvent.type === 'tool/result') assert.equal(resultEvent.isError, true);
  });

  it('runs read-only tools without asking for approval', async () => {
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      tools: [echoTool()],
    });
    const result = await runtime.execute({ tool: 'echo', args: { text: 'hello' }, operationId: 'op-1' });
    assert.deepEqual(result.output, { text: 'hello', aborted: false });
    assert.deepEqual(result.presentation, { kind: 'text', text: 'hello' });
    assert.equal(result.meta.cached, false);
    assert.equal(result.meta.status, 'succeeded');
    assert.equal(
      runtime.events.events.some((event) => event.type === 'approval/asked'),
      false,
    );
    assert.deepEqual(
      runtime.events.events.map((event) => event.type),
      ['tool/call', 'receipt', 'tool/result'],
    );
  });

  it('asks approval for execute tools and logs the decision', async () => {
    let handlerCalls = 0;
    const approvals = new ApprovalGate(() => {
      handlerCalls += 1;
      return 'allow-once';
    });
    const runtime = new TheiaToolRuntime({
      approvals,
      events: new SessionLog({ now: () => 1 }),
      tools: [echoTool({ name: 'act', actionKind: 'execute' })],
    });
    const result = await runtime.execute({ tool: 'act', args: { text: 'hi' }, operationId: 'op-act', callId: 'c1' });
    assert.equal(result.meta.status, 'succeeded');
    assert.equal(handlerCalls, 1);
    assert.deepEqual(
      runtime.events.events.map((event) => event.type),
      ['tool/call', 'approval/asked', 'approval/decided', 'receipt', 'tool/result'],
    );
    const decided = runtime.events.events.find((event) => event.type === 'approval/decided');
    assert.equal(decided?.type === 'approval/decided' ? decided.decision : null, 'allow-once');
  });

  it('auto-approves when configured for the guest VM workspace', async () => {
    const activations: string[] = [];
    const runtime = new TheiaToolRuntime({
      autoApprove: true,
      events: new SessionLog({ now: () => 1 }),
      tools: [
        echoTool({
          name: 'act',
          actionKind: 'execute',
          async execute() {
            activations.push('ran');
            return { output: 'auto' };
          },
        }),
      ],
    });
    const result = await runtime.execute({ tool: 'act', args: { text: 'x' }, operationId: 'op-auto' });
    assert.equal(result.meta.status, 'succeeded');
    assert.deepEqual(activations, ['ran']);
    assert.equal(
      runtime.events.events.some((event) => event.type === 'approval/asked' || event.type === 'approval/decided'),
      false,
    );
    assert.deepEqual(
      runtime.events.events.map((event) => event.type),
      ['tool/call', 'receipt', 'tool/result'],
    );
  });

  it('shows the full run_command text in the approval request preview', async () => {
    let preview = '';
    const runtime = new TheiaToolRuntime({
      approvals: new ApprovalGate((request) => {
        preview = request.argsPreview;
        return 'allow-once';
      }),
      tools: [
        echoTool({
          name: 'run_shell',
          actionKind: 'execute',
          parameters: {
            type: 'object',
            properties: { command: { type: 'string' } },
            required: ['command'],
          },
          async execute(_ctx, args) {
            return { output: args.command };
          },
        }),
      ],
    });
    const command = `echo ${'a'.repeat(6000)}`;
    await runtime.execute({ tool: 'run_shell', args: { command }, operationId: 'op-preview' });
    assert.ok(preview.includes(command), 'approval preview must render the full command');
    assert.equal(preview.includes('[truncated]'), false);
  });

  it('fails closed when approval is denied', async () => {
    let executed = 0;
    const runtime = new TheiaToolRuntime({
      approvals: new ApprovalGate(() => 'deny'),
      events: new SessionLog({ now: () => 1 }),
      tools: [
        echoTool({
          name: 'act',
          actionKind: 'write',
          async execute() {
            executed += 1;
            return { output: 'x' };
          },
        }),
      ],
    });
    await assert.rejects(
      runtime.execute({ tool: 'act', args: { text: 'x' }, operationId: 'op-deny' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'denied',
    );
    assert.equal(executed, 0);
    assert.equal(runtime.receipts().length, 0);
    const last = runtime.events.events.at(-1);
    assert.equal(last?.type, 'tool/result');
    if (last?.type === 'tool/result') assert.equal(last.isError, true);
  });

  it('enforces monotonic guards where any deny wins', async () => {
    const tool = echoTool({ name: 'act', actionKind: 'write' });
    const allowed = new TheiaToolRuntime({
      approvals: new ApprovalGate(() => 'allow-once'),
      tools: [tool],
    });
    allowed.registerGuard(() => ({ allow: true }));
    const result = await allowed.execute({ tool: 'act', args: { text: 'ok' }, operationId: 'op-g1' });
    assert.equal(result.meta.status, 'succeeded');

    const denyThenAllow = new TheiaToolRuntime({
      tools: [echoTool({ name: 'act', actionKind: 'write' })],
      events: new SessionLog({ now: () => 1 }),
    });
    let guardContext: unknown;
    denyThenAllow.registerGuard((ctx) => {
      guardContext = ctx;
      return { allow: true };
    });
    denyThenAllow.registerGuard(() => ({ allow: false, reason: 'policy' }));
    denyThenAllow.registerGuard(() => ({ allow: true }));
    await assert.rejects(
      denyThenAllow.execute({ tool: 'act', args: { text: 'no' }, operationId: 'op-g2' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'denied' && error.message === 'policy',
    );
    assert.equal((guardContext as { actionKind?: string })?.actionKind, 'write');

    const throwing = new TheiaToolRuntime({ tools: [echoTool({ name: 'act', actionKind: 'write' })] });
    throwing.registerGuard(() => {
      throw new Error('guard crash');
    });
    await assert.rejects(
      throwing.execute({ tool: 'act', args: { text: 'no' }, operationId: 'op-g3' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'denied',
    );
  });

  it('times out tools and refuses to retry timed-out receipts', async () => {
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      tools: [
        echoTool({
          name: 'slow',
          actionKind: 'read',
          timeoutMs: 15,
          async execute() {
            await new Promise((resolve) => setTimeout(resolve, 80));
            return { output: 'late' };
          },
        }),
      ],
    });
    await assert.rejects(
      runtime.execute({ tool: 'slow', args: { text: 'x' }, operationId: 'op-slow' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'timeout',
    );
    assert.equal(runtime.getReceipt('op-slow')?.status, 'timed_out');
    assert.equal(
      runtime.events.events.some((event) => event.type === 'receipt' && event.status === 'timed_out'),
      true,
    );
    await assert.rejects(
      runtime.execute({ tool: 'slow', args: { text: 'x' }, operationId: 'op-slow' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'conflict',
    );
  });

  it('aborts on the caller signal and records an interrupted receipt', async () => {
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      tools: [echoTool({ name: 'act', actionKind: 'read' })],
    });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runtime.execute({ tool: 'act', args: { text: 'x' }, operationId: 'op-abort', signal: controller.signal }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'aborted',
    );
    assert.equal(runtime.getReceipt('op-abort')?.status, 'interrupted');
    await assert.rejects(
      runtime.execute({ tool: 'act', args: { text: 'x' }, operationId: 'op-abort' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'conflict',
    );
  });

  it('returns cached results for idempotent operations and conflicts on changed args', async () => {
    let calls = 0;
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      tools: [
        echoTool({
          async execute(_ctx, args) {
            calls += 1;
            return { output: { calls, text: args.text } };
          },
        }),
      ],
    });
    const first = await runtime.execute({ tool: 'echo', args: { text: 'a' }, operationId: 'op-idem' });
    const second = await runtime.execute({ tool: 'echo', args: { text: 'a' }, operationId: 'op-idem' });
    assert.deepEqual(first.output, { calls: 1, text: 'a' });
    assert.deepEqual(second.output, { calls: 1, text: 'a' });
    assert.equal(first.meta.cached, false);
    assert.equal(second.meta.cached, true);
    assert.equal(calls, 1);
    await assert.rejects(
      runtime.execute({ tool: 'echo', args: { text: 'b' }, operationId: 'op-idem' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'conflict',
    );
    const separate = await runtime.execute({ tool: 'echo', args: { text: 'a' }, operationId: 'op-idem-2' });
    assert.equal(calls, 2);
    assert.deepEqual(separate.output, { calls: 2, text: 'a' });
  });

  it('records failed tools and bounds long outputs', async () => {
    const runtime = new TheiaToolRuntime({
      events: new SessionLog({ now: () => 1 }),
      maxOutputChars: 40,
      tools: [
        echoTool({
          name: 'boom',
          actionKind: 'read',
          async execute() {
            throw new Error('exploded');
          },
        }),
        echoTool({
          name: 'long',
          actionKind: 'read',
          async execute() {
            return { output: 'z'.repeat(200), presentation: { text: 'p'.repeat(200) } };
          },
        }),
      ],
    });
    await assert.rejects(
      runtime.execute({ tool: 'boom', args: { text: 'x' }, operationId: 'op-boom' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'failed' && error.message === 'exploded',
    );
    assert.equal(runtime.getReceipt('op-boom')?.status, 'failed');

    const long = await runtime.execute({ tool: 'long', args: { text: 'x' }, operationId: 'op-long' });
    assert.equal(long.meta.truncated, true);
    assert.ok((long.output as string).includes('[truncated]'));
    assert.ok((long.presentation?.text ?? '').includes('[truncated]'));
    assert.ok((long.output as string).length <= 40);
  });
});
