// Theia subagent spawning: tool validation and bounds, runtime meta forwarding,
// isolated child agent recursion, limits (depth/fan-out/steps), abort
// propagation, least-privilege tool intersection and wiring.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TheiaAgent, type TheiaSubagentOptions } from '../src/lib/theia/agent.ts';
import { theiaGuestTools } from '../src/lib/theia/agent-wiring.ts';
import { buildTheiaTranscript } from '../src/lib/theia/chat-transcript.ts';
import { createRunCommandTool, THEIA_RUN_COMMAND_TOOL_NAME } from '../src/lib/theia/dev-tools.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import type { TheiaModelRequest, TheiaModelStreamEvent } from '../src/lib/theia/model-client.ts';
import {
  createBuiltinPluginRegistry,
  THEIA_BUILTIN_PLUGINS,
  THEIA_DEV_PLUGIN,
  validatePluginManifest,
} from '../src/lib/theia/plugins.ts';
import { THEIA_BUILTIN_AGENT_PRESETS, THEIA_PRESET_TOOL_OPTIONS } from '../src/lib/theia/presets.ts';
import {
  createSpawnSubagentTool,
  THEIA_SPAWN_SUBAGENT_TOOL_NAME,
  THEIA_SUBAGENT_MAX_OUTPUT_CHARS,
  THEIA_SUBAGENT_MAX_TASK_CHARS,
} from '../src/lib/theia/subagent.ts';
import { buildSubagentSteps } from '../src/lib/theia/subagent-runner.ts';
import { TheiaToolError, TheiaToolRuntime } from '../src/lib/theia/tools.ts';
import type {
  TheiaAgentPreset,
  TheiaProviderCredential,
  TheiaSubagentRequest,
  TheiaSubagentResult,
  TheiaSubagentStep,
  TheiaToolDefinition,
} from '../src/lib/theia/types.ts';

const credential: TheiaProviderCredential = {
  provider: 'openrouter',
  apiKey: 'sk-test',
  defaultModel: 'model-a',
};

interface StreamScript {
  events?: TheiaModelStreamEvent[];
  error?: unknown;
}

function makeRoutingStream(handler: (request: TheiaModelRequest, index: number) => StreamScript): {
  stream: (request: TheiaModelRequest) => AsyncGenerator<TheiaModelStreamEvent>;
  requests: TheiaModelRequest[];
} {
  const requests: TheiaModelRequest[] = [];
  let index = 0;
  async function* stream(request: TheiaModelRequest): AsyncGenerator<TheiaModelStreamEvent> {
    requests.push(request);
    const current = index;
    index += 1;
    const script = handler(request, current);
    for (const event of script.events ?? []) yield event;
    if (script.error !== undefined) throw script.error;
  }
  return { stream, requests };
}

function makeTool(
  name: string,
  actionKind: 'read' | 'execute' = 'read',
  onExecute?: (args: Record<string, unknown>) => unknown,
): TheiaToolDefinition {
  return {
    name,
    description: `Test tool ${name}`,
    actionKind,
    parameters: {
      type: 'object',
      properties: { input: { type: 'string' } },
    },
    async execute(_ctx, args) {
      return { output: onExecute ? onExecute(args) : { called: name, args } };
    },
  };
}

function preset(overrides: Partial<TheiaAgentPreset> = {}): TheiaAgentPreset {
  return {
    id: 'standard',
    name: 'Standard',
    description: 'Test preset',
    tools: ['read_file', THEIA_SPAWN_SUBAGENT_TOOL_NAME],
    maxSteps: 4,
    builtin: true,
    ...overrides,
  };
}

function setupAgent(options: {
  tools: TheiaToolDefinition[];
  stream: (request: TheiaModelRequest) => AsyncIterable<TheiaModelStreamEvent>;
  subagent?: TheiaSubagentOptions;
  depth?: number;
  maxSteps?: number;
  now?: () => number;
}): { agent: TheiaAgent; log: SessionLog; runtime: TheiaToolRuntime } {
  const log = new SessionLog({ now: options.now ?? (() => 1000) });
  const runtime = new TheiaToolRuntime({
    autoApprove: true,
    events: log,
    sessionId: 'theia-agent',
    tools: options.tools,
    now: options.now ?? (() => 1000),
  });
  const agent = new TheiaAgent({
    tools: runtime,
    sessionLog: log,
    sessionId: 'theia-agent',
    stream: options.stream,
    subagent: options.subagent,
    depth: options.depth,
    maxSteps: options.maxSteps,
    now: options.now ?? (() => 1000),
  });
  return { agent, log, runtime };
}

function toolResultEvents(log: SessionLog) {
  return log.events.filter((event) => event.type === 'tool/result');
}

function toolResultEvent(log: SessionLog, callId: string) {
  return log.events.find((event) => event.type === 'tool/result' && event.callId === callId);
}

function errorFromOutput(output: unknown): { code?: string; message?: string } | undefined {
  if (!output || typeof output !== 'object') return undefined;
  return (output as { error?: { code?: string; message?: string } }).error;
}

describe('spawn_subagent tool', () => {
  it('declares its manifest metadata', () => {
    const tool = createSpawnSubagentTool();
    assert.equal(tool.name, THEIA_SPAWN_SUBAGENT_TOOL_NAME);
    assert.equal(tool.actionKind, 'execute');
    assert.deepEqual(tool.parameters.required, ['task']);
    assert.equal(tool.parameters.properties?.task?.type, 'string');
    assert.equal(tool.parameters.properties?.preset?.type, 'string');
    assert.match(tool.description, /untrusted/i);
    assert.ok((tool.timeoutMs ?? 0) >= 120_000);
  });

  it('denies when no runner is configured', async () => {
    const runtime = new TheiaToolRuntime({ autoApprove: true, tools: [createSpawnSubagentTool()] });
    await assert.rejects(
      runtime.execute({ tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, args: { task: 'do it' }, operationId: 'op-1' }),
      (error: unknown) =>
        error instanceof TheiaToolError && error.code === 'denied' && /Subagents are not enabled/.test(error.message),
    );
    const result = toolResultEvents(runtime.events)[0];
    assert.equal(result?.type, 'tool/result');
    if (result?.type === 'tool/result') {
      assert.equal(result.isError, true);
      assert.equal(errorFromOutput(result.output)?.code, 'denied');
    }
  });

  it('rejects missing, empty and oversize tasks', async () => {
    const tool = createSpawnSubagentTool();
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      operationId: 'op-1',
      tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
      runSubagent: async () => {
        throw new Error('runner should not be called');
      },
    };
    await assert.rejects(
      tool.execute(ctx, { task: '   ' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
    );
    await assert.rejects(
      tool.execute(ctx, { task: 'x'.repeat(THEIA_SUBAGENT_MAX_TASK_CHARS + 1) }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
    );
    await assert.rejects(
      tool.execute(ctx, { task: 42 }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
    );
    await assert.rejects(
      tool.execute(ctx, { task: 'ok', preset: '   ' }),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'invalid-args',
    );
  });

  it('trims task and preset and forwards operationId, signal and bounded result', async () => {
    const tool = createSpawnSubagentTool();
    const controller = new AbortController();
    const seen: TheiaSubagentRequest[] = [];
    const steps = Array.from({ length: 40 }, (_, index) => ({
      tool: `tool_${index}`,
      status: (index === 5 ? 'error' : 'ok') as 'ok' | 'error',
    }));
    const result: TheiaSubagentResult = {
      status: 'completed',
      text: 'y'.repeat(THEIA_SUBAGENT_MAX_OUTPUT_CHARS + 500),
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
      depth: 1,
      steps,
    };
    const output = await tool.execute(
      {
        signal: controller.signal,
        operationId: 'op-42',
        tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
        runSubagent: async (request) => {
          seen.push(request);
          return result;
        },
      },
      { task: '  Summarise the file  ', preset: '  worker  ' },
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].task, 'Summarise the file');
    assert.equal(seen[0].presetId, 'worker');
    assert.equal(seen[0].operationId, 'op-42');
    assert.equal(seen[0].signal, controller.signal);
    const body = output.output as { status: string; text: string; usage: unknown; depth: number; untrusted: boolean };
    assert.equal(body.status, 'completed');
    assert.equal(body.depth, 1);
    assert.equal(body.untrusted, true);
    assert.deepEqual(body.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10 });
    assert.ok(body.text.length <= THEIA_SUBAGENT_MAX_OUTPUT_CHARS);
    assert.ok(body.text.startsWith('yyyy'));
    const meta = output.meta as { subagent?: { depth: number; status: string; steps: unknown[] } };
    assert.deepEqual(Object.keys(meta), ['subagent']);
    assert.equal(meta.subagent?.depth, 1);
    assert.equal(meta.subagent?.status, 'completed');
    assert.equal(meta.subagent?.steps.length, 32);
    assert.deepEqual(meta.subagent?.steps[5], { tool: 'tool_5', status: 'error' });
    assert.deepEqual(meta.subagent?.steps[0], { tool: 'tool_0', status: 'ok' });
  });

  it('throws aborted before and after the runner when the signal is aborted', async () => {
    const tool = createSpawnSubagentTool();
    const pre = new AbortController();
    pre.abort();
    await assert.rejects(
      tool.execute(
        {
          signal: pre.signal,
          operationId: 'op-pre',
          tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
          runSubagent: async () => {
            throw new Error('runner should not be called');
          },
        },
        { task: 'do it' },
      ),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'aborted',
    );

    const during = new AbortController();
    await assert.rejects(
      tool.execute(
        {
          signal: during.signal,
          operationId: 'op-during',
          tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
          runSubagent: async () => {
            during.abort();
            return { status: 'completed', text: 'late', depth: 1, steps: [] };
          },
        },
        { task: 'do it' },
      ),
      (error: unknown) => error instanceof TheiaToolError && error.code === 'aborted',
    );
  });

  it('preserves bounded nested child steps in meta and drops malformed entries', async () => {
    const tool = createSpawnSubagentTool();
    const controller = new AbortController();
    const nestedChildren = Array.from({ length: 30 }, (_, index) => ({
      tool: `grand_${index}`,
      status: 'ok' as const,
    }));
    const result = {
      status: 'completed',
      text: 'ok',
      depth: 2,
      steps: [
        { tool: 'spawn_subagent', status: 'ok', children: nestedChildren },
        { tool: '', status: 'ok' },
        { tool: 'read_file', status: 'weird' },
        { tool: 'write_file', status: 'ok' },
        { tool: 'ignored_after_cap', status: 'ok' },
      ],
    } as unknown as TheiaSubagentResult;
    const output = await tool.execute(
      {
        signal: controller.signal,
        operationId: 'op-nested',
        tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
        runSubagent: async () => result,
      },
      { task: 'dig' },
    );
    const meta = output.meta as {
      subagent?: { depth: number; status: string; steps: { tool: string; status: string; children?: unknown[] }[] };
    };
    assert.equal(meta.subagent?.depth, 2);
    assert.equal(meta.subagent?.status, 'completed');
    assert.equal(meta.subagent?.steps.length, 2);
    assert.equal(meta.subagent?.steps[0]?.tool, 'spawn_subagent');
    assert.equal(meta.subagent?.steps[0]?.children?.length, 30);
    assert.deepEqual(meta.subagent?.steps[1], { tool: 'write_file', status: 'ok' });
    const countTree = (nodes: unknown): number => {
      if (!Array.isArray(nodes)) return 0;
      let total = 0;
      for (const node of nodes) {
        total += 1;
        const children = (node as { children?: unknown }).children;
        total += countTree(children);
      }
      return total;
    };
    assert.equal(countTree(meta.subagent?.steps), 32);
  });

  it('caps nested subagent step depth and normalises invalid depth/status', async () => {
    const tool = createSpawnSubagentTool();
    const controller = new AbortController();
    interface RawStep {
      tool: string;
      status: string;
      children?: RawStep[];
    }
    const nodeAt = (depth: number): RawStep => ({
      tool: `tool_${depth}`,
      status: 'ok',
      ...(depth < 6 ? { children: [nodeAt(depth + 1)] } : {}),
    });
    const result = {
      status: '',
      text: 'x',
      depth: Number.NaN,
      steps: [nodeAt(1), nodeAt(2), nodeAt(3), nodeAt(4), nodeAt(5)],
    } as unknown as TheiaSubagentResult;
    const output = await tool.execute(
      {
        signal: controller.signal,
        operationId: 'op-deep',
        tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
        runSubagent: async () => result,
      },
      { task: 'deep' },
    );
    const body = output.output as { status: string; depth: number };
    assert.equal(body.status, 'completed');
    assert.equal(body.depth, 0);
    const meta = output.meta as {
      subagent?: { depth: number; status: string; steps: { tool: string; children?: unknown[] }[] };
    };
    assert.equal(meta.subagent?.depth, 0);
    assert.equal(meta.subagent?.status, 'completed');
    let cursor = meta.subagent?.steps[0] as { tool: string; children?: { children?: unknown }[] } | undefined;
    const tools: string[] = [];
    while (cursor) {
      tools.push(cursor.tool);
      cursor = cursor.children?.[0] as typeof cursor;
    }
    assert.ok(tools.length > 0 && tools.length <= 5);
    assert.deepEqual(tools, ['tool_1', 'tool_2', 'tool_3', 'tool_4', 'tool_5']);
  });

  it('forwards runSubagent through the runtime and merges meta into tool/result', async () => {
    const runtime = new TheiaToolRuntime({ autoApprove: true, tools: [createSpawnSubagentTool()] });
    let called = 0;
    const result = await runtime.execute({
      tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
      args: { task: 'check', preset: 'standard' },
      operationId: 'op-rt',
      runSubagent: async (request) => {
        called += 1;
        assert.equal(request.presetId, 'standard');
        return {
          status: 'completed',
          text: 'child worked',
          depth: 1,
          steps: [{ tool: 'read_file', status: 'ok' }],
        };
      },
    });
    assert.equal(called, 1);
    assert.deepEqual(result.output, {
      status: 'completed',
      text: 'child worked',
      usage: null,
      depth: 1,
      untrusted: true,
    });
    const event = toolResultEvents(runtime.events).find((entry) => entry.type === 'tool/result');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.equal(event.isError, undefined);
      assert.equal(event.meta?.operationId, 'op-rt');
      assert.equal(event.meta?.status, 'succeeded');
      assert.equal(typeof event.meta?.durationMs, 'number');
      assert.deepEqual(event.meta?.subagent, {
        depth: 1,
        status: 'completed',
        steps: [{ tool: 'read_file', status: 'ok' }],
      });
      assert.equal(JSON.stringify(event.meta).includes('sk-test'), false);
    }
  });
});

describe('buildSubagentSteps', () => {
  it('builds flat steps from tool call/result pairs', () => {
    const log = new SessionLog({ now: () => 100 });
    log.append({ type: 'tool/call', callId: 'c1', tool: 'read_file', args: {} });
    log.append({ type: 'tool/result', callId: 'c1', tool: 'read_file', output: {}, isError: false });
    log.append({ type: 'tool/call', callId: 'c2', tool: 'run_command', args: {} });
    log.append({ type: 'tool/result', callId: 'c2', tool: 'run_command', output: {}, isError: true });
    assert.deepEqual(buildSubagentSteps(log.events), [
      { tool: 'read_file', status: 'ok' },
      { tool: 'run_command', status: 'error' },
    ]);
  });

  it('nests child steps from spawn_subagent meta recursively', () => {
    const log = new SessionLog({ now: () => 100 });
    log.append({ type: 'tool/call', callId: 's1', tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, args: {} });
    log.append({
      type: 'tool/result',
      callId: 's1',
      tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
      output: {},
      meta: {
        subagent: {
          depth: 2,
          status: 'completed',
          steps: [
            { tool: 'run_command', status: 'ok' },
            {
              tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
              status: 'ok',
              children: [{ tool: 'read_file', status: 'error' }],
            },
          ],
        },
      },
    });
    assert.deepEqual(buildSubagentSteps(log.events), [
      {
        tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
        status: 'ok',
        children: [
          { tool: 'run_command', status: 'ok' },
          {
            tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
            status: 'ok',
            children: [{ tool: 'read_file', status: 'error' }],
          },
        ],
      },
    ]);
  });

  it('ignores malformed nested meta and bounds the whole step tree', () => {
    const malformed = new SessionLog({ now: () => 100 });
    malformed.append({ type: 'tool/call', callId: 's1', tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, args: {} });
    malformed.append({
      type: 'tool/result',
      callId: 's1',
      tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
      output: {},
      meta: { subagent: { depth: 1, status: 'completed', steps: 'nope' } },
    });
    assert.deepEqual(buildSubagentSteps(malformed.events), [{ tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, status: 'ok' }]);

    const capped = new SessionLog({ now: () => 100 });
    capped.append({ type: 'tool/call', callId: 's1', tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, args: {} });
    capped.append({
      type: 'tool/result',
      callId: 's1',
      tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
      output: {},
      meta: {
        subagent: {
          depth: 2,
          status: 'completed',
          steps: [
            {
              tool: 'spawn_subagent',
              status: 'ok',
              children: Array.from({ length: 40 }, (_, index) => ({
                tool: `grand_${index}`,
                status: 'ok',
              })),
            },
          ],
        },
      },
    });
    const steps = buildSubagentSteps(capped.events);
    const count = (nodes: readonly TheiaSubagentStep[]): number => {
      let total = 0;
      for (const node of nodes) {
        total += 1;
        if (node.children) total += count(node.children);
      }
      return total;
    };
    assert.equal(count(steps), 32);
    assert.equal(steps[0]?.children?.length, 1);
    assert.equal(steps[0]?.children?.[0]?.children?.length, 30);
  });
});

describe('TheiaAgent subagent spawning', () => {
  it('runs an isolated child, returns bounded output and records meta.subagent', async () => {
    let parentCalls = 0;
    let childCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        const current = childCalls;
        childCalls += 1;
        if (current === 0) {
          return {
            events: [
              {
                type: 'done',
                content: '',
                toolCalls: [{ callId: 'c-read', tool: 'read_file', args: { input: 'x' }, operationId: 'c-op-1' }],
                usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
              },
            ],
          };
        }
        return {
          events: [
            {
              type: 'done',
              content: 'Child result text',
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            },
          ],
        };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: '  Research topic  ', preset: 'standard' },
                  operationId: 'op-spawn',
                },
              ],
              usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
            },
          ],
        };
      }
      return {
        events: [
          {
            type: 'done',
            content: 'Parent answer',
            toolCalls: [],
            usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
          },
        ],
      };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool(), makeTool('read_file', 'read', () => ({ content: 'ok' }))],
      stream: stream.stream,
      subagent: {
        maxDepth: 1,
        maxSteps: 4,
        maxPerTurn: 2,
        resolvePreset: (presetId) => (presetId === 'standard' ? preset() : null),
      },
    });
    const result = await agent.runTurn({ userText: 'Start', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Parent answer');
    // Parent turn usage excludes child usage.
    assert.deepEqual(result.usage, { inputTokens: 8, outputTokens: 3, totalTokens: 11 });

    assert.equal(childCalls, 2);
    assert.equal(stream.requests.length, 4);
    const childRequests = stream.requests.filter((request) => request.sessionId?.includes(':subagent:'));
    assert.equal(childRequests.length, 2);
    assert.equal(childRequests[0].sessionId, 'theia-agent:subagent:op-spawn');
    assert.deepEqual(
      childRequests[0].tools?.map((tool) => tool.name),
      ['read_file'],
    );
    assert.equal(childRequests[0].messages[1]?.content, 'Research topic');
    assert.ok(childRequests[0].signal instanceof AbortSignal);
    assert.equal(childRequests[0].signal.aborted, false);

    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.equal(event.isError, undefined);
      assert.deepEqual(event.output, {
        status: 'completed',
        text: 'Child result text',
        usage: { inputTokens: 110, outputTokens: 55, totalTokens: 165 },
        depth: 1,
        untrusted: true,
      });
      assert.deepEqual(event.meta?.subagent, {
        depth: 1,
        status: 'completed',
        steps: [{ tool: 'read_file', status: 'ok' }],
      });
      assert.equal(event.meta?.operationId, 'op-spawn');
    }
    // Child events stay out of the parent log.
    assert.equal(
      log.events.some((entry) => entry.type === 'user/message' && entry.text === 'Research topic'),
      false,
    );
    assert.equal(
      log.events.some((entry) => entry.type === 'assistant/message' && entry.text === 'Child result text'),
      false,
    );
    assert.equal(
      log.events.some((entry) => entry.type === 'user/message' && entry.text === 'Start'),
      true,
    );
  });

  it('propagates nested grandchild steps through meta and the transcript timeline', async () => {
    const requests: TheiaModelRequest[] = [];
    const counters = { parent: 0, child: 0, grandchild: 0 };
    async function* stream(request: TheiaModelRequest): AsyncGenerator<TheiaModelStreamEvent> {
      requests.push(request);
      const sessionId = request.sessionId ?? '';
      if (sessionId.split(':subagent:').length === 3) {
        const current = counters.grandchild;
        counters.grandchild += 1;
        if (current === 0) {
          yield {
            type: 'done',
            content: '',
            toolCalls: [{ callId: 'g-read', tool: 'read_file', args: { input: 'x' }, operationId: 'g-op' }],
          };
          return;
        }
        yield { type: 'done', content: 'Grandchild done', toolCalls: [] };
        return;
      }
      if (sessionId.includes(':subagent:')) {
        const current = counters.child;
        counters.child += 1;
        if (current === 0) {
          yield {
            type: 'done',
            content: '',
            toolCalls: [
              {
                callId: 'c-spawn',
                tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                args: { task: 'grandchild task' },
                operationId: 'op-child-spawn',
              },
            ],
          };
          return;
        }
        yield { type: 'done', content: 'Child done', toolCalls: [] };
        return;
      }
      const current = counters.parent;
      counters.parent += 1;
      if (current === 0) {
        yield {
          type: 'done',
          content: '',
          toolCalls: [
            {
              callId: 'p-spawn',
              tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
              args: { task: 'child task' },
              operationId: 'op-root-spawn',
            },
          ],
        };
        return;
      }
      yield { type: 'done', content: 'Parent done', toolCalls: [] };
    }
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool(), makeTool('read_file', 'read', () => ({ content: 'ok' }))],
      stream,
      subagent: { maxDepth: 2, maxSteps: 4, maxPerTurn: 2, resolvePreset: () => preset() },
    });
    const result = await agent.runTurn({ userText: 'Start', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Parent done');
    assert.equal(counters.grandchild, 2);
    const grandchildRequests = requests.filter((request) => (request.sessionId ?? '').split(':subagent:').length === 3);
    assert.ok(grandchildRequests.length >= 1);
    assert.deepEqual(
      grandchildRequests[0]?.tools?.map((tool) => tool.name),
      ['read_file'],
    );
    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.deepEqual(event.meta?.subagent, {
        depth: 1,
        status: 'completed',
        steps: [
          {
            tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
            status: 'ok',
            children: [{ tool: 'read_file', status: 'ok' }],
          },
        ],
      });
    }
    const entries = buildTheiaTranscript(log.events);
    const spawnEntry = entries.find((entry) => entry.role === 'tool' && entry.text === THEIA_SPAWN_SUBAGENT_TOOL_NAME);
    assert.ok(spawnEntry?.subagent);
    assert.deepEqual(spawnEntry.subagent.steps, [
      {
        tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
        status: 'ok',
        children: [{ tool: 'read_file', status: 'ok' }],
      },
    ]);
  });

  it('rejects unknown subagent presets', async () => {
    const stream = makeRoutingStream((_request, index) => {
      if (index === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'do it', preset: 'missing' },
                  operationId: 'op-missing',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Recovered', toolCalls: [] }] };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool()],
      stream: stream.stream,
      subagent: {
        resolvePreset: () => null,
      },
    });
    const result = await agent.runTurn({ userText: 'go', credential });
    assert.equal(result.status, 'completed');
    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.equal(event.isError, true);
      assert.equal(errorFromOutput(event.output)?.code, 'denied');
      assert.match(errorFromOutput(event.output)?.message ?? '', /Unknown subagent preset/);
    }
    assert.equal(stream.requests.length, 2);
  });

  it('enforces the depth limit on the root and inside a child', async () => {
    const rootStream = makeRoutingStream((_request, index) => {
      if (index === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'too deep' },
                  operationId: 'op-depth',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Done', toolCalls: [] }] };
    });
    const root = setupAgent({
      tools: [createSpawnSubagentTool()],
      stream: rootStream.stream,
      subagent: { maxDepth: 0, resolvePreset: () => preset() },
    });
    await root.agent.runTurn({ userText: 'go', credential });
    const rootEvent = toolResultEvent(root.log, 'p-spawn');
    assert.equal(rootEvent?.type, 'tool/result');
    if (rootEvent?.type === 'tool/result') {
      assert.equal(errorFromOutput(rootEvent.output)?.code, 'denied');
      assert.match(errorFromOutput(rootEvent.output)?.message ?? '', /Subagent depth limit reached/);
    }

    // A child already at depth 1 cannot spawn another child.
    const childStream = makeRoutingStream((_request, index) => {
      if (index === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'c-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'nested' },
                  operationId: 'op-nested',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Stopped', toolCalls: [] }] };
    });
    const child = setupAgent({
      tools: [createSpawnSubagentTool()],
      stream: childStream.stream,
      depth: 1,
      subagent: { maxDepth: 1, resolvePreset: () => preset() },
    });
    const childResult = await child.agent.runTurn({ userText: 'go', credential });
    assert.equal(childResult.status, 'completed');
    const childEvent = toolResultEvent(child.log, 'c-spawn');
    assert.equal(childEvent?.type, 'tool/result');
    if (childEvent?.type === 'tool/result') {
      assert.equal(errorFromOutput(childEvent.output)?.code, 'denied');
      assert.match(errorFromOutput(childEvent.output)?.message ?? '', /Subagent depth limit reached/);
    }
  });

  it('removes spawn_subagent from a child at the depth cap and reports the failed step', async () => {
    let childCalls = 0;
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        const current = childCalls;
        childCalls += 1;
        if (current === 0) {
          return {
            events: [
              {
                type: 'done',
                content: '',
                toolCalls: [{ callId: 'c-nested', tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, args: { task: 'nested' } }],
              },
            ],
          };
        }
        return { events: [{ type: 'done', content: 'Child done', toolCalls: [] }] };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'child task' },
                  operationId: 'op-nested-child',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Parent done', toolCalls: [] }] };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool(), makeTool('read_file', 'read')],
      stream: stream.stream,
      subagent: { maxDepth: 1, maxSteps: 4, resolvePreset: () => preset() },
    });
    await agent.runTurn({ userText: 'Parent', credential });
    const childRequests = stream.requests.filter((request) => request.sessionId?.includes(':subagent:'));
    assert.ok(childRequests.length >= 1);
    assert.deepEqual(
      childRequests[0].tools?.map((tool) => tool.name),
      ['read_file'],
    );
    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.deepEqual(event.meta?.subagent, {
        depth: 1,
        status: 'completed',
        steps: [{ tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME, status: 'error' }],
      });
    }
  });

  it('intersects child tools with the parent allowlist and excludes unknown or extra tools', async () => {
    const childPreset = preset({
      tools: ['run_command', 'read_file', 'unknown_tool', THEIA_SPAWN_SUBAGENT_TOOL_NAME],
      maxSteps: 4,
    });
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        return { events: [{ type: 'done', content: 'child done', toolCalls: [] }] };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'child task' },
                  operationId: 'op-least',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Parent done', toolCalls: [] }] };
    });
    const { agent } = setupAgent({
      tools: [
        createSpawnSubagentTool(),
        makeTool(THEIA_RUN_COMMAND_TOOL_NAME, 'execute'),
        makeTool('read_file', 'read'),
        makeTool('exec_cmd', 'execute'),
      ],
      stream: stream.stream,
      subagent: { maxDepth: 2, resolvePreset: () => childPreset },
    });
    await agent.runTurn({
      userText: 'Parent',
      credential,
      allowedTools: [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME],
    });
    const childRequest = stream.requests.find((request) => request.sessionId?.includes(':subagent:'));
    assert.ok(childRequest);
    assert.deepEqual(
      childRequest.tools?.map((tool) => tool.name).sort(),
      [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME].sort(),
    );
  });

  it('uses preset tools when the parent has no allowlist and clamps the child depth', async () => {
    const childPreset = preset({
      tools: ['run_command', 'read_file', THEIA_SPAWN_SUBAGENT_TOOL_NAME],
      maxSteps: 4,
    });
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        return { events: [{ type: 'done', content: 'child done', toolCalls: [] }] };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'child task' },
                  operationId: 'op-default-tools',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Parent done', toolCalls: [] }] };
    });
    const { agent } = setupAgent({
      tools: [
        createSpawnSubagentTool(),
        makeTool(THEIA_RUN_COMMAND_TOOL_NAME, 'execute'),
        makeTool('read_file', 'read'),
      ],
      stream: stream.stream,
      subagent: { maxDepth: 1, resolvePreset: () => childPreset },
    });
    await agent.runTurn({ userText: 'Parent', credential });
    const childRequest = stream.requests.find((request) => request.sessionId?.includes(':subagent:'));
    assert.ok(childRequest);
    assert.deepEqual(
      childRequest.tools?.map((tool) => tool.name),
      [THEIA_RUN_COMMAND_TOOL_NAME, 'read_file'],
    );
  });

  it('enforces maxPerTurn and resets the spawn count on the next turn', async () => {
    let childCalls = 0;
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        childCalls += 1;
        return { events: [{ type: 'done', content: `child ${childCalls}`, toolCalls: [] }] };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'spawn-1',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'one' },
                  operationId: 'op-1',
                },
                {
                  callId: 'spawn-2',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'two' },
                  operationId: 'op-2',
                },
                {
                  callId: 'spawn-3',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'three' },
                  operationId: 'op-3',
                },
              ],
            },
          ],
        };
      }
      if (current === 1) return { events: [{ type: 'done', content: 'Turn one', toolCalls: [] }] };
      if (current === 2) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'spawn-4',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'four' },
                  operationId: 'op-4',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Turn two', toolCalls: [] }] };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool()],
      stream: stream.stream,
      subagent: { maxPerTurn: 2, maxDepth: 1, resolvePreset: () => preset({ tools: ['read_file'] }) },
    });
    const first = await agent.runTurn({ userText: 'first', credential });
    assert.equal(first.status, 'completed');
    assert.equal(childCalls, 2);
    const third = toolResultEvent(log, 'spawn-3');
    assert.equal(third?.type, 'tool/result');
    if (third?.type === 'tool/result') {
      assert.equal(third.isError, true);
      assert.equal(errorFromOutput(third.output)?.code, 'denied');
      assert.match(errorFromOutput(third.output)?.message ?? '', /per-turn limit/i);
    }
    const firstResult = toolResultEvent(log, 'spawn-1');
    const secondResult = toolResultEvent(log, 'spawn-2');
    assert.equal(firstResult?.type, 'tool/result');
    assert.equal(secondResult?.type, 'tool/result');
    if (firstResult?.type === 'tool/result') assert.equal(firstResult.isError, undefined);
    if (secondResult?.type === 'tool/result') assert.equal(secondResult.isError, undefined);

    const second = await agent.runTurn({ userText: 'second', credential });
    assert.equal(second.status, 'completed');
    assert.equal(childCalls, 3);
    const fourth = toolResultEvent(log, 'spawn-4');
    assert.equal(fourth?.type, 'tool/result');
    if (fourth?.type === 'tool/result') assert.equal(fourth.isError, undefined);
  });

  it('propagates parent abort into the running child', async () => {
    const controller = new AbortController();
    let childRequest: TheiaModelRequest | undefined;
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        childRequest = request;
        controller.abort();
        return { events: [{ type: 'done', content: 'should not complete', toolCalls: [] }] };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'long task' },
                  operationId: 'op-abort',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'never', toolCalls: [] }] };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool()],
      stream: stream.stream,
      subagent: { resolvePreset: () => preset({ tools: ['read_file'] }) },
    });
    const result = await agent.runTurn({ userText: 'go', credential, signal: controller.signal });
    assert.equal(result.status, 'aborted');
    assert.ok(childRequest);
    assert.equal(childRequest.signal?.aborted, true);
    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.equal(event.isError, true);
      assert.equal(errorFromOutput(event.output)?.code, 'aborted');
    }
    const parentRequests = stream.requests.filter((request) => !request.sessionId?.includes(':subagent:'));
    assert.equal(parentRequests.length, 1);
  });

  it('caps child steps by the subagent maxSteps limit', async () => {
    let childCalls = 0;
    let parentCalls = 0;
    const stream = makeRoutingStream((request) => {
      if (request.sessionId?.includes(':subagent:')) {
        childCalls += 1;
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: `c-${childCalls}`,
                  tool: 'read_file',
                  args: { input: 'x' },
                  operationId: `c-op-${childCalls}`,
                },
              ],
            },
          ],
        };
      }
      const current = parentCalls;
      parentCalls += 1;
      if (current === 0) {
        return {
          events: [
            {
              type: 'done',
              content: '',
              toolCalls: [
                {
                  callId: 'p-spawn',
                  tool: THEIA_SPAWN_SUBAGENT_TOOL_NAME,
                  args: { task: 'loop task' },
                  operationId: 'op-steps',
                },
              ],
            },
          ],
        };
      }
      return { events: [{ type: 'done', content: 'Parent done', toolCalls: [] }] };
    });
    const { agent, log } = setupAgent({
      tools: [createSpawnSubagentTool(), makeTool('read_file', 'read')],
      stream: stream.stream,
      subagent: { maxDepth: 1, maxSteps: 2, resolvePreset: () => preset({ maxSteps: 5, tools: ['read_file'] }) },
    });
    const result = await agent.runTurn({ userText: 'Parent', credential });
    assert.equal(result.status, 'completed');
    assert.equal(childCalls, 2);
    const event = toolResultEvent(log, 'p-spawn');
    assert.equal(event?.type, 'tool/result');
    if (event?.type === 'tool/result') {
      assert.deepEqual(event.output, {
        status: 'max-steps',
        text: '',
        usage: null,
        depth: 1,
        untrusted: true,
      });
      assert.deepEqual(event.meta?.subagent, {
        depth: 1,
        status: 'max-steps',
        steps: [
          { tool: 'read_file', status: 'ok' },
          { tool: 'read_file', status: 'ok' },
        ],
      });
    }
  });
});

describe('subagent wiring, presets and plugins', () => {
  it('registers spawn_subagent in guest tools with unique names', () => {
    const names = theiaGuestTools(() => null).map((tool) => tool.name);
    assert.deepEqual(names, [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME]);
    assert.equal(new Set(names).size, names.length);
    // Keep the helper exercised with the real command tool factory too.
    assert.equal(typeof createRunCommandTool, 'function');
  });

  it('enables spawn_subagent in the Standard preset and preset tool options', () => {
    assert.ok(THEIA_PRESET_TOOL_OPTIONS.includes(THEIA_SPAWN_SUBAGENT_TOOL_NAME));
    assert.ok(THEIA_PRESET_TOOL_OPTIONS.includes(THEIA_RUN_COMMAND_TOOL_NAME));
    const standard = THEIA_BUILTIN_AGENT_PRESETS.find((entry) => entry.id === 'standard');
    assert.ok(standard);
    assert.deepEqual(standard.tools, [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME]);
    for (const id of ['plan', 'chat']) {
      const presetEntry = THEIA_BUILTIN_AGENT_PRESETS.find((entry) => entry.id === id);
      assert.ok(presetEntry);
      assert.deepEqual(presetEntry.tools, []);
    }
  });

  it('keeps plugin manifests valid and owns spawn_subagent on the Dev plugin', () => {
    assert.deepEqual(validatePluginManifest(THEIA_DEV_PLUGIN), []);
    assert.ok(THEIA_DEV_PLUGIN.tools?.includes(THEIA_SPAWN_SUBAGENT_TOOL_NAME));
    const registry = createBuiltinPluginRegistry();
    assert.ok(registry.get('dev')?.tools?.includes(THEIA_SPAWN_SUBAGENT_TOOL_NAME));
    for (const plugin of THEIA_BUILTIN_PLUGINS) {
      assert.deepEqual(validatePluginManifest(plugin), []);
    }
    const owned = THEIA_BUILTIN_PLUGINS.flatMap((plugin) => plugin.tools ?? []);
    assert.equal(new Set(owned).size, owned.length);
  });
});
