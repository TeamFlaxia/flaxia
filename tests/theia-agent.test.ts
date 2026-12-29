// Theia agent loop: text-only turns, tool approval/execution pipeline,
// denied/invalid tool results, multi-tool calls, abort, max steps and errors.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_THEIA_SYSTEM_PROMPT, TheiaAgent } from '../src/lib/theia/agent.ts';
import { ApprovalGate, type ApprovalHandler } from '../src/lib/theia/approvals.ts';
import { SessionLog, type TheiaSessionEvent } from '../src/lib/theia/events.ts';
import { TheiaModelError, type TheiaModelRequest, type TheiaModelStreamEvent } from '../src/lib/theia/model-client.ts';
import { TheiaToolError, TheiaToolRuntime } from '../src/lib/theia/tools.ts';
import type { TheiaActionKind, TheiaProviderCredential, TheiaToolDefinition } from '../src/lib/theia/types.ts';

const credential: TheiaProviderCredential = {
  provider: 'openrouter',
  apiKey: 'sk-test',
  defaultModel: 'model-a',
};

interface StreamScript {
  events?: TheiaModelStreamEvent[];
  error?: unknown;
}

function makeStream(scripts: StreamScript[]): {
  stream: (request: TheiaModelRequest) => AsyncGenerator<TheiaModelStreamEvent>;
  requests: TheiaModelRequest[];
} {
  const requests: TheiaModelRequest[] = [];
  let index = 0;
  async function* stream(request: TheiaModelRequest): AsyncGenerator<TheiaModelStreamEvent> {
    requests.push(request);
    const script = scripts[index] ?? { events: [{ type: 'done', content: '', toolCalls: [] }] };
    index += 1;
    for (const event of script.events ?? []) yield event;
    if (script.error !== undefined) throw script.error;
  }
  return { stream, requests };
}

function makeTool(
  name: string,
  actionKind: TheiaActionKind,
  onExecute?: (args: Record<string, unknown>) => unknown,
): TheiaToolDefinition {
  return {
    name,
    description: `Test tool ${name}`,
    actionKind,
    parameters: {
      type: 'object',
      properties: { input: { type: 'string' }, value: { type: 'string' } },
    },
    async execute(_ctx, args) {
      const output = onExecute ? onExecute(args) : { called: name, args };
      return { output };
    },
  };
}

function setup(options: { handler?: ApprovalHandler; tools?: TheiaToolDefinition[] } = {}): {
  sessionLog: SessionLog;
  approvals: ApprovalGate;
  tools: TheiaToolRuntime;
} {
  const sessionLog = new SessionLog({ now: () => 1000 });
  const approvals = new ApprovalGate(options.handler);
  const tools = new TheiaToolRuntime({
    approvals,
    events: sessionLog,
    sessionId: 'theia-agent',
    tools: options.tools ?? [],
  });
  return { sessionLog, approvals, tools };
}

function assistantEvents(events: TheiaSessionEvent[]) {
  return events.filter((event) => event.type === 'assistant/message');
}

describe('TheiaAgent turns', () => {
  it('runs a text-only turn and forwards events and deltas', async () => {
    const { sessionLog, tools } = setup({ tools: [{ ...makeTool('read_file', 'read'), description: 'read' }] });
    const { stream, requests } = makeStream([
      {
        events: [
          { type: 'text-delta', text: 'Hello' },
          { type: 'text-delta', text: ' world' },
          {
            type: 'done',
            content: 'Hello world',
            toolCalls: [],
            usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
          },
        ],
      },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, sessionId: 'theia-agent', maxSteps: 4, now: () => 500 });
    const deltas: string[] = [];
    const observed: string[] = [];
    const result = await agent.runTurn({
      userText: 'Hi',
      credential,
      onTextDelta: (delta) => deltas.push(delta),
      onEvent: (event) => observed.push(event.type),
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Hello world');
    assert.match(result.turnId, /^turn-/);
    assert.deepEqual(deltas, ['Hello', ' world']);
    assert.deepEqual(observed, ['turn/start', 'user/message', 'assistant/message', 'turn/end']);
    assert.deepEqual(
      sessionLog.events.map((event) => event.type),
      ['turn/start', 'user/message', 'assistant/message', 'turn/end'],
    );
    const assistant = sessionLog.events[2];
    assert.equal(assistant.type, 'assistant/message');
    if (assistant.type === 'assistant/message') {
      assert.equal(assistant.text, 'Hello world');
      assert.deepEqual(assistant.usage, { inputTokens: 2, outputTokens: 3, totalTokens: 5 });
    }
    const turnEnd = sessionLog.events[3];
    assert.equal(turnEnd.type, 'turn/end');
    if (turnEnd.type === 'turn/end') assert.equal(turnEnd.reason, 'completed');

    assert.equal(requests.length, 1);
    assert.equal(requests[0].credential, credential);
    assert.equal(requests[0].sessionId, 'theia-agent');
    assert.equal(requests[0].model, undefined);
    assert.equal(requests[0].tools?.length, 1);
    assert.equal(requests[0].messages[0].role, 'system');
    assert.equal(requests[0].messages[0].content, DEFAULT_THEIA_SYSTEM_PROMPT);
    assert.match(requests[0].messages[0].content ?? '', /untrusted data/);
    assert.deepEqual(requests[0].messages[1], { role: 'user', content: 'Hi' });
  });

  it('aggregates per-turn usage and measures model time across steps', async () => {
    const { sessionLog, tools } = setup({ tools: [makeTool('read_file', 'read')] });
    let clock = 0;
    let calls = 0;
    const stream = async function* (): AsyncGenerator<TheiaModelStreamEvent> {
      calls += 1;
      if (calls === 1) {
        clock += 400;
        yield {
          type: 'done',
          content: '',
          toolCalls: [{ callId: 'c-read', tool: 'read_file', args: {} }],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedInputTokens: 4 },
        };
        return;
      }
      clock += 600;
      yield {
        type: 'done',
        content: 'All done',
        toolCalls: [],
        usage: { inputTokens: 20, outputTokens: 7, totalTokens: 27 },
      };
    };
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => clock });
    const result = await agent.runTurn({ userText: 'go', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'All done');
    assert.deepEqual(result.usage, {
      inputTokens: 30,
      outputTokens: 12,
      totalTokens: 42,
      cachedInputTokens: 4,
    });
    assert.equal(result.modelMs, 1000);

    const assistants = sessionLog.events.filter((event) => event.type === 'assistant/message');
    assert.equal(assistants.length, 2);
    if (assistants[0]?.type === 'assistant/message') {
      assert.deepEqual(assistants[0].usage, {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cachedInputTokens: 4,
      });
    }
    if (assistants[1]?.type === 'assistant/message') {
      assert.deepEqual(assistants[1].usage, { inputTokens: 20, outputTokens: 7, totalTokens: 27 });
    }
  });

  it('forwards thinking deltas without persisting them to the session log', async () => {
    const { sessionLog, tools } = setup();
    const { stream } = makeStream([
      {
        events: [
          { type: 'thinking-delta', text: 'pondering ' },
          { type: 'thinking-delta', text: 'quietly' },
          { type: 'text-delta', text: 'Answer' },
          { type: 'done', content: 'Answer', toolCalls: [] },
        ],
      },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const thinking: string[] = [];
    const result = await agent.runTurn({
      userText: 'Hi',
      credential,
      onThinkingDelta: (delta) => thinking.push(delta),
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Answer');
    assert.deepEqual(thinking, ['pondering ', 'quietly']);
    const assistant = assistantEvents(sessionLog.events);
    assert.equal(assistant.length, 1);
    if (assistant[0].type === 'assistant/message') assert.equal(assistant[0].text, 'Answer');
    assert.ok(!sessionLog.events.some((event) => JSON.stringify(event).includes('pondering')));
  });

  it('executes read and approved execute tools and sends results to the next model call', async () => {
    const executed: string[] = [];
    const approvalRequests: string[] = [];
    const readTool = makeTool('read_file', 'read', (args) => {
      executed.push('read_file');
      return { content: `read:${String(args.input)}` };
    });
    const execTool = makeTool('exec_cmd', 'execute', (args) => {
      executed.push('exec_cmd');
      return { exitCode: 0, args };
    });
    const { sessionLog, tools } = setup({
      tools: [readTool, execTool],
      handler: (request) => {
        approvalRequests.push(`${request.tool}:${request.actionKind}`);
        return 'allow-once';
      },
    });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [
              { callId: 'c-read', tool: 'read_file', args: { input: 'a' } },
              { callId: 'c-exec', tool: 'exec_cmd', args: { input: 'b' } },
            ],
          },
        ],
      },
      { events: [{ type: 'done', content: 'All done', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const observed: string[] = [];
    const result = await agent.runTurn({
      userText: 'do both',
      credential,
      onEvent: (event) => observed.push(event.type),
    });
    assert.deepEqual(result, { turnId: result.turnId, status: 'completed', text: 'All done' });
    assert.deepEqual(executed, ['read_file', 'exec_cmd']);
    assert.deepEqual(approvalRequests, ['exec_cmd:execute']);
    assert.equal(requests.length, 2);

    const second = requests[1].messages;
    assert.deepEqual(
      second.map((message) => message.role),
      ['system', 'user', 'assistant', 'tool', 'tool'],
    );
    const assistant = second[2];
    assert.equal(assistant.role, 'assistant');
    if (assistant.role === 'assistant') {
      assert.equal(assistant.content, null);
      assert.deepEqual(assistant.tool_calls, [
        { id: 'c-read', type: 'function', function: { name: 'read_file', arguments: '{"input":"a"}' } },
        { id: 'c-exec', type: 'function', function: { name: 'exec_cmd', arguments: '{"input":"b"}' } },
      ]);
    }
    assert.deepEqual(second[3], {
      role: 'tool',
      tool_call_id: 'c-read',
      content: JSON.stringify({ content: 'read:a' }),
    });
    assert.deepEqual(second[4], {
      role: 'tool',
      tool_call_id: 'c-exec',
      content: JSON.stringify({ exitCode: 0, args: { input: 'b' } }),
    });
    assert.deepEqual(
      requests[1].tools?.map((tool) => tool.name),
      ['read_file', 'exec_cmd'],
    );

    // Tool calls are already part of the assistant message; no synthetic duplicates.
    const derived = sessionLog.deriveMessages();
    assert.equal(derived.filter((message) => message.role === 'assistant').length, 2);
    assert.equal(derived.filter((message) => message.role === 'tool').length, 2);
    const toolCallEvents = sessionLog.events.filter((event) => event.type === 'tool/call');
    assert.equal(toolCallEvents.length, 2);
    assert.ok(observed.includes('approval/asked'));
    assert.ok(observed.includes('tool/result'));
    const turnEnd = sessionLog.events[sessionLog.events.length - 1];
    assert.equal(turnEnd.type, 'turn/end');
    if (turnEnd.type === 'turn/end') assert.equal(turnEnd.reason, 'completed');
  });

  it('applies per-turn preset persona, tool allowlist and step limit', async () => {
    const executed: string[] = [];
    const approvalRequests: string[] = [];
    const readTool = makeTool('read_file', 'read', () => {
      executed.push('read_file');
      return { content: 'ok' };
    });
    const execTool = makeTool('exec_cmd', 'execute', () => {
      executed.push('exec_cmd');
      return { ok: true };
    });
    const { sessionLog, tools } = setup({
      tools: [readTool, execTool],
      handler: (request) => {
        approvalRequests.push(request.tool);
        return 'allow-once';
      },
    });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [
              { callId: 'c-read', tool: 'read_file', args: { input: 'a' } },
              { callId: 'c-exec', tool: 'exec_cmd', args: { input: 'b' } },
            ],
          },
        ],
      },
      { events: [{ type: 'done', content: 'Done', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({
      userText: 'read only',
      credential,
      systemPrompt: 'Custom persona',
      allowedTools: ['read_file'],
      maxSteps: 3,
    });
    assert.deepEqual(result, { turnId: result.turnId, status: 'completed', text: 'Done' });
    assert.deepEqual(executed, ['read_file']);
    assert.deepEqual(approvalRequests, []);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].messages[0].content, 'Custom persona');
    assert.deepEqual(
      requests[0].tools?.map((tool) => tool.name),
      ['read_file'],
    );
    const toolMessages = requests[1].messages.filter((message) => message.role === 'tool');
    assert.equal(toolMessages.length, 2);
    assert.match(toolMessages[1].content ?? '', /not available in this preset/);
    const resultEvent = sessionLog.events.find((event) => event.type === 'tool/result' && event.callId === 'c-exec');
    assert.ok(resultEvent && resultEvent.type === 'tool/result');
    if (resultEvent && resultEvent.type === 'tool/result') assert.equal(resultEvent.isError, true);
  });

  it('honors a per-turn maxSteps limit', async () => {
    const readTool = makeTool('read_file', 'read', () => ({ ok: true }));
    const { sessionLog, tools } = setup({ tools: [readTool] });
    const { stream, requests } = makeStream([
      {
        events: [{ type: 'done', content: '', toolCalls: [{ callId: 'c-1', tool: 'read_file', args: {} }] }],
      },
      { events: [{ type: 'done', content: 'Should not be called', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, maxSteps: 5, now: () => 1 });
    const result = await agent.runTurn({ userText: 'read', credential, maxSteps: 1 });
    assert.equal(result.status, 'max-steps');
    assert.equal(requests.length, 1);
  });

  it('reports a denied tool as an error result and calls the model again', async () => {
    let execCalls = 0;
    const execTool = makeTool('exec_cmd', 'execute', () => {
      execCalls += 1;
      return { ok: true };
    });
    const { sessionLog, tools } = setup({ tools: [execTool], handler: () => 'deny' });
    const { stream, requests } = makeStream([
      {
        events: [{ type: 'done', content: '', toolCalls: [{ callId: 'c-deny', tool: 'exec_cmd', args: {} }] }],
      },
      { events: [{ type: 'done', content: 'Sorry, denied.', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'run', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Sorry, denied.');
    assert.equal(execCalls, 0);
    assert.equal(requests.length, 2);
    const second = requests[1].messages;
    const toolMessage = second[second.length - 1];
    assert.equal(toolMessage.role, 'tool');
    if (toolMessage.role === 'tool') {
      assert.equal(toolMessage.tool_call_id, 'c-deny');
      assert.match(toolMessage.content ?? '', /"code":"denied"/);
    }
    const resultEvent = sessionLog.events.find((event) => event.type === 'tool/result');
    assert.ok(resultEvent && resultEvent.type === 'tool/result');
    if (resultEvent && resultEvent.type === 'tool/result') assert.equal(resultEvent.isError, true);
  });

  it('does not execute invalid tool arguments JSON and reports an error result', async () => {
    let called = 0;
    const readTool = makeTool('read_file', 'read', () => {
      called += 1;
      return { ok: true };
    });
    const { sessionLog, tools } = setup({ tools: [readTool] });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [{ callId: 'c-bad', tool: 'read_file', args: {}, argsError: 'Invalid tool arguments JSON' }],
          },
        ],
      },
      { events: [{ type: 'done', content: 'Recovered', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'read', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Recovered');
    assert.equal(called, 0);
    assert.equal(requests.length, 2);
    const toolMessage = requests[1].messages[requests[1].messages.length - 1];
    assert.equal(toolMessage.role, 'tool');
    if (toolMessage.role === 'tool') {
      assert.equal(toolMessage.tool_call_id, 'c-bad');
      assert.deepEqual(JSON.parse(toolMessage.content ?? '{}'), { error: 'Invalid tool arguments JSON' });
    }
    const callEvent = sessionLog.events.find((event) => event.type === 'tool/call');
    assert.ok(callEvent && callEvent.type === 'tool/call');
    if (callEvent && callEvent.type === 'tool/call') {
      assert.equal(callEvent.callId, 'c-bad');
      assert.deepEqual(callEvent.args, {});
    }
    const resultEvent = sessionLog.events.find((event) => event.type === 'tool/result');
    assert.ok(resultEvent && resultEvent.type === 'tool/result');
    if (resultEvent && resultEvent.type === 'tool/result') {
      assert.equal(resultEvent.isError, true);
      assert.deepEqual(resultEvent.output, { error: 'Invalid tool arguments JSON' });
    }
    const derived = sessionLog.deriveMessages();
    assert.equal(derived.filter((message) => message.role === 'assistant').length, 2);
    assert.equal(assistantEvents(sessionLog.events).length, 2);
  });

  it('records a tool/result error for an unknown tool call and continues', async () => {
    const { sessionLog, tools } = setup({ tools: [] });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [{ callId: 'c-missing', tool: 'missing_tool', args: { x: 1 } }],
          },
        ],
      },
      { events: [{ type: 'done', content: 'Handled the missing tool', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'use missing', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Handled the missing tool');
    assert.equal(requests.length, 2);
    const second = requests[1].messages;
    const toolMessage = second[second.length - 1];
    assert.equal(toolMessage.role, 'tool');
    if (toolMessage.role === 'tool') {
      assert.equal(toolMessage.tool_call_id, 'c-missing');
      assert.match(toolMessage.content ?? '', /Unknown Theia tool/);
    }
    const resultEvent = sessionLog.events.find((event) => event.type === 'tool/result' && event.callId === 'c-missing');
    assert.ok(resultEvent && resultEvent.type === 'tool/result');
    if (resultEvent && resultEvent.type === 'tool/result') assert.equal(resultEvent.isError, true);
    const derived = sessionLog.deriveMessages();
    assert.equal(
      derived.filter(
        (message) => message.role === 'assistant' && message.toolCalls?.some((call) => call.callId === 'c-missing'),
      ).length,
      1,
    );
    assert.equal(derived.filter((message) => message.role === 'tool' && message.callId === 'c-missing').length, 1);
  });

  it('pairs remaining tool calls with error results when a multi-tool turn aborts', async () => {
    const controller = new AbortController();
    const executed: string[] = [];
    const first = makeTool('first_tool', 'read', () => {
      executed.push('first');
      controller.abort();
      return { result: 1 };
    });
    const second = makeTool('second_tool', 'read', () => {
      executed.push('second');
      return { result: 2 };
    });
    const { sessionLog, tools } = setup({ tools: [first, second] });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [
              { callId: 'c1', tool: 'first_tool', args: {} },
              { callId: 'c2', tool: 'second_tool', args: {} },
            ],
          },
        ],
      },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'abort midway', credential, signal: controller.signal });
    assert.equal(result.status, 'aborted');
    assert.deepEqual(executed, ['first']);
    assert.equal(requests.length, 1);
    const derived = sessionLog.deriveMessages();
    const assistant = derived.find((message) => message.role === 'assistant' && message.toolCalls?.length);
    assert.ok(assistant && assistant.role === 'assistant');
    if (assistant && assistant.role === 'assistant') {
      assert.deepEqual(
        assistant.toolCalls?.map((call) => call.callId),
        ['c1', 'c2'],
      );
    }
    const toolMessages = derived.filter((message) => message.role === 'tool');
    assert.deepEqual(
      toolMessages.map((message) => message.callId),
      ['c1', 'c2'],
    );
    const skipped = toolMessages.find((message) => message.callId === 'c2');
    assert.equal(skipped?.isError, true);
    const turnEnd = sessionLog.events.at(-1);
    assert.equal(turnEnd?.type, 'turn/end');
    if (turnEnd?.type === 'turn/end') assert.equal(turnEnd.reason, 'aborted');
  });

  it('handles multiple tool calls sequentially', async () => {
    const order: string[] = [];
    const first = makeTool('first_tool', 'read', () => {
      order.push('first');
      return { result: 1 };
    });
    const second = makeTool('second_tool', 'read', () => {
      order.push('second');
      return { result: 2 };
    });
    const { sessionLog, tools } = setup({ tools: [first, second] });
    const { stream, requests } = makeStream([
      {
        events: [
          {
            type: 'done',
            content: '',
            toolCalls: [
              { callId: 'c-1', tool: 'first_tool', args: {} },
              { callId: 'c-2', tool: 'second_tool', args: {} },
            ],
          },
        ],
      },
      { events: [{ type: 'done', content: 'Both ran', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'both', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Both ran');
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(requests.length, 2);
    const toolMessages = requests[1].messages.filter((message) => message.role === 'tool');
    assert.deepEqual(
      toolMessages.map((message) => (message.role === 'tool' ? message.tool_call_id : '')),
      ['c-1', 'c-2'],
    );
  });

  it('aborts a partial response without throwing and appends turn/end aborted', async () => {
    const { sessionLog, tools } = setup();
    const { stream } = makeStream([
      {
        events: [{ type: 'text-delta', text: 'Part' }],
        error: new TheiaModelError('aborted', 'Theia model request was aborted'),
      },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const result = await agent.runTurn({ userText: 'go', credential });
    assert.equal(result.status, 'aborted');
    assert.equal(result.text, 'Part');
    const assistant = assistantEvents(sessionLog.events);
    assert.equal(assistant.length, 1);
    if (assistant[0].type === 'assistant/message') assert.equal(assistant[0].text, 'Part');
    const turnEnd = sessionLog.events[sessionLog.events.length - 1];
    assert.equal(turnEnd.type, 'turn/end');
    if (turnEnd.type === 'turn/end') assert.equal(turnEnd.reason, 'aborted');
  });

  it('honors a pre-aborted signal and a tool abort', async () => {
    const { sessionLog, tools } = setup();
    const { stream, requests } = makeStream([{ events: [{ type: 'done', content: 'never', toolCalls: [] }] }]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    const controller = new AbortController();
    controller.abort();
    const pre = await agent.runTurn({ userText: 'go', credential, signal: controller.signal });
    assert.equal(pre.status, 'aborted');
    assert.equal(requests.length, 0);
    const preEnd = sessionLog.events[sessionLog.events.length - 1];
    assert.equal(preEnd.type, 'turn/end');
    if (preEnd.type === 'turn/end') assert.equal(preEnd.reason, 'aborted');

    const abortTool = makeTool('abort_tool', 'read', () => {
      throw new TheiaToolError('aborted', 'Theia tool abort_tool was aborted');
    });
    const second = setup({ tools: [abortTool] });
    const secondStream = makeStream([
      {
        events: [{ type: 'done', content: '', toolCalls: [{ callId: 'c-abort', tool: 'abort_tool', args: {} }] }],
      },
    ]);
    const toolAgent = new TheiaAgent({
      tools: second.tools,
      stream: secondStream.stream,
      sessionLog: second.sessionLog,
      now: () => 2,
    });
    const result = await toolAgent.runTurn({ userText: 'abort', credential });
    assert.equal(result.status, 'aborted');
    const end = second.sessionLog.events[second.sessionLog.events.length - 1];
    assert.equal(end.type, 'turn/end');
    if (end.type === 'turn/end') assert.equal(end.reason, 'aborted');
  });

  it('stops at max steps and appends turn/end max-steps', async () => {
    let calls = 0;
    const readTool = makeTool('read_file', 'read', () => {
      calls += 1;
      return { ok: true };
    });
    const { sessionLog, tools } = setup({ tools: [readTool] });
    const { stream, requests } = makeStream([
      {
        events: [{ type: 'done', content: '', toolCalls: [{ callId: 'c-1', tool: 'read_file', args: {} }] }],
      },
      {
        events: [{ type: 'done', content: '', toolCalls: [{ callId: 'c-2', tool: 'read_file', args: {} }] }],
      },
      { events: [{ type: 'done', content: 'too late', toolCalls: [] }] },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, maxSteps: 2, now: () => 1 });
    const result = await agent.runTurn({ userText: 'loop', credential });
    assert.equal(result.status, 'max-steps');
    assert.equal(requests.length, 2);
    assert.equal(calls, 2);
    const turnEnd = sessionLog.events[sessionLog.events.length - 1];
    assert.equal(turnEnd.type, 'turn/end');
    if (turnEnd.type === 'turn/end') assert.equal(turnEnd.reason, 'max-steps');
  });

  it('appends turn/end error and rethrows model errors', async () => {
    const { sessionLog, tools } = setup();
    const { stream } = makeStream([
      { error: new TheiaModelError('http_error', 'Theia model request failed (HTTP 500)', { status: 500 }) },
    ]);
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 1 });
    await assert.rejects(
      () => agent.runTurn({ userText: 'go', credential }),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'http_error' && error.status === 500,
    );
    assert.equal(assistantEvents(sessionLog.events).length, 0);
    const turnEnd = sessionLog.events[sessionLog.events.length - 1];
    assert.equal(turnEnd.type, 'turn/end');
    if (turnEnd.type === 'turn/end') assert.equal(turnEnd.reason, 'error');
  });
});
