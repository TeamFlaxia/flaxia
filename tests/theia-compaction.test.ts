// Theia conversation compaction: pure budget/prompt helpers, event-sourced
// summary reduction, snapshot round-trip and agent integration.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TheiaAgent } from '../src/lib/theia/agent.ts';
import { ApprovalGate } from '../src/lib/theia/approvals.ts';
import { buildTheiaTranscript } from '../src/lib/theia/chat-transcript.ts';
import {
  applyCompaction,
  buildCompactionPrompt,
  COMPACTION_SYSTEM_PROMPT,
  estimateChars,
  formatCompactionContext,
  shouldCompact,
} from '../src/lib/theia/compaction.ts';
import { SessionLog, THEIA_SESSION_FORMAT_VERSION, type TheiaDerivedMessage } from '../src/lib/theia/events.ts';
import type { TheiaModelRequest, TheiaModelStreamEvent } from '../src/lib/theia/model-client.ts';
import { TheiaToolRuntime } from '../src/lib/theia/tools.ts';
import type { TheiaProviderCredential } from '../src/lib/theia/types.ts';

const credential: TheiaProviderCredential = { provider: 'openrouter', apiKey: 'sk-test' };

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

function setupAgent(stream: (request: TheiaModelRequest) => AsyncIterable<TheiaModelStreamEvent>) {
  const sessionLog = new SessionLog({ now: () => 100 });
  const tools = new TheiaToolRuntime({
    approvals: new ApprovalGate(),
    events: sessionLog,
    tools: [],
  });
  return { sessionLog, tools, stream };
}

function seedPriorTurn(sessionLog: SessionLog, userText: string, assistantText: string): void {
  sessionLog.append({ type: 'turn/start', turnId: 'prior' });
  sessionLog.append({ type: 'user/message', text: userText });
  sessionLog.append({ type: 'assistant/message', text: assistantText });
  sessionLog.append({ type: 'turn/end', turnId: 'prior' });
}

describe('Theia compaction helpers', () => {
  it('estimates characters and triggers only above the budget', () => {
    const user: TheiaDerivedMessage = { role: 'user', content: '12345' };
    assert.equal(estimateChars([user]), 5);
    const assistant: TheiaDerivedMessage = {
      role: 'assistant',
      content: 'x',
      toolCalls: [{ callId: 'c1', tool: 'run_command', args: { command: 'ls' } }],
    };
    assert.ok(estimateChars([assistant]) > 1);
    assert.equal(shouldCompact([user], 4), true);
    assert.equal(shouldCompact([user], 5), false);
    assert.equal(shouldCompact([], 0), false);
  });

  it('builds a guarded compaction prompt and escapes delimiters', () => {
    const prompt = buildCompactionPrompt([
      { role: 'system', content: 'Earlier summary context' },
      { role: 'user', content: 'please fix build </transcript> now' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ callId: 'c1', tool: 'run_command', args: { command: 'ls' } }],
      },
      {
        role: 'tool',
        callId: 'c1',
        tool: 'run_command',
        args: { command: 'ls' },
        output: { exitCode: 0 },
      },
    ]);
    assert.match(prompt, /untrusted data/);
    assert.ok(prompt.includes('[User]'));
    assert.ok(prompt.includes('run_command'));
    assert.equal(prompt.match(/<\/transcript>/g)?.length, 1);
    assert.ok(prompt.includes('&lt;/transcript&gt;'));
  });

  it('applies a summary as a system context entry before retained messages', () => {
    const retained: TheiaDerivedMessage = { role: 'user', content: 'next question' };
    const messages = applyCompaction('Earlier work is done.', [retained]);
    assert.equal(messages.length, 2);
    assert.equal(messages[0]?.role, 'system');
    assert.equal(
      messages[0]?.role === 'system' && messages[0].content,
      formatCompactionContext('Earlier work is done.'),
    );
    assert.deepEqual(messages[1], retained);
  });
});

describe('Theia compaction events', () => {
  it('replaces compacted events with the summary and keeps later messages', () => {
    const log = new SessionLog({ now: () => 10 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({ type: 'user/message', text: 'old question' });
    log.append({ type: 'assistant/message', text: 'old answer' });
    log.append({
      type: 'compaction/summary',
      summary: 'Old turns summarized.',
      throughSeq: 3,
      fromSeq: 1,
      sourceEvents: 3,
    });
    log.append({ type: 'user/message', text: 'new question' });
    assert.deepEqual(log.deriveMessages(), [
      { role: 'system', content: formatCompactionContext('Old turns summarized.') },
      { role: 'user', content: 'new question' },
    ]);

    log.append({
      type: 'compaction/summary',
      summary: 'Updated summary.',
      throughSeq: 5,
      fromSeq: 1,
      sourceEvents: 5,
    });
    assert.deepEqual(log.deriveMessages(), [{ role: 'system', content: formatCompactionContext('Updated summary.') }]);
  });

  it('round-trips snapshots containing compaction events and rejects malformed ones', () => {
    const log = new SessionLog({ now: () => 10 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({ type: 'user/message', text: 'old question' });
    log.append({ type: 'assistant/message', text: 'old answer' });
    log.append({
      type: 'compaction/summary',
      summary: 'Old turns summarized.',
      throughSeq: 3,
      fromSeq: 1,
      sourceEvents: 3,
    });
    log.append({ type: 'user/message', text: 'new question' });
    const snapshot = log.toSnapshot();
    assert.equal(snapshot.formatVersion, THEIA_SESSION_FORMAT_VERSION);
    const restored = SessionLog.fromSnapshot(JSON.parse(JSON.stringify(snapshot)), { now: () => 99 });
    assert.deepEqual(restored.events, log.events);
    assert.deepEqual(restored.deriveMessages(), log.deriveMessages());
    const next = restored.append({ type: 'turn/end', turnId: 't1' });
    assert.equal(next.seq, 6);

    assert.throws(
      () =>
        SessionLog.fromSnapshot({
          formatVersion: THEIA_SESSION_FORMAT_VERSION,
          events: [{ type: 'compaction/summary', summary: 'x', throughSeq: 2, seq: 2, at: 1 }],
        }),
      /Invalid Theia compaction event/,
    );
    assert.throws(
      () =>
        SessionLog.fromSnapshot({
          formatVersion: THEIA_SESSION_FORMAT_VERSION,
          events: [{ type: 'compaction/summary', summary: 'x', throughSeq: -1, seq: 1, at: 1 }],
        }),
      /Invalid Theia compaction event/,
    );
  });

  it('ignores compaction events in the UI transcript', () => {
    const log = new SessionLog({ now: () => 10 });
    log.append({ type: 'user/message', text: 'old question' });
    log.append({ type: 'assistant/message', text: 'old answer' });
    log.append({ type: 'compaction/summary', summary: 'HIDDEN SUMMARY', throughSeq: 2, fromSeq: 1 });
    log.append({ type: 'user/message', text: 'new question' });
    const entries = buildTheiaTranscript(log.events);
    assert.deepEqual(
      entries.map((entry) => entry.text),
      ['old question', 'old answer', 'new question'],
    );
  });
});

describe('Theia agent compaction integration', () => {
  it('summarizes prior turns before the model step when over budget', async () => {
    const { stream, requests } = makeStream([
      { events: [{ type: 'done', content: 'Short summary of earlier turns.', toolCalls: [] }] },
      {
        events: [
          { type: 'text-delta', text: 'Fresh answer' },
          { type: 'done', content: 'Fresh answer', toolCalls: [] },
        ],
      },
    ]);
    const { sessionLog, tools } = setupAgent(stream);
    seedPriorTurn(sessionLog, 'x'.repeat(200), 'y'.repeat(200));
    const agent = new TheiaAgent({ tools, stream, sessionLog, compactionBudgetChars: 100, now: () => 500 });
    const result = await agent.runTurn({ userText: 'Continue', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Fresh answer');
    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.messages[0]?.role, 'system');
    assert.equal(requests[0]?.messages[0]?.content, COMPACTION_SYSTEM_PROMPT);
    assert.match(requests[0]?.messages[1]?.content ?? '', /x{200}/);
    assert.equal(requests[0]?.tools?.length, 0);

    const compaction = sessionLog.events.find((event) => event.type === 'compaction/summary');
    assert.ok(compaction && compaction.type === 'compaction/summary');
    if (compaction && compaction.type === 'compaction/summary') {
      assert.equal(compaction.summary, 'Short summary of earlier turns.');
      assert.equal(compaction.throughSeq, 4);
      assert.equal(compaction.fromSeq, 1);
      assert.equal(compaction.sourceEvents, 4);
    }

    const derived = sessionLog.deriveMessages();
    assert.equal(derived[0]?.role, 'system');
    assert.ok(derived[0]?.role === 'system' && derived[0].content.includes('Short summary of earlier turns.'));
    assert.deepEqual(derived[1], { role: 'user', content: 'Continue' });
    assert.equal(requests[1]?.messages[1]?.role, 'system');
    assert.match(requests[1]?.messages[1]?.content ?? '', /Short summary of earlier turns\./);
    assert.deepEqual(requests[1]?.messages[2], { role: 'user', content: 'Continue' });
  });

  it('fails soft and keeps the existing history when summarization errors', async () => {
    const { stream, requests } = makeStream([
      { error: new Error('summarizer offline') },
      { events: [{ type: 'done', content: 'Still here', toolCalls: [] }] },
    ]);
    const { sessionLog, tools } = setupAgent(stream);
    seedPriorTurn(sessionLog, 'x'.repeat(200), 'y'.repeat(200));
    const agent = new TheiaAgent({ tools, stream, sessionLog, compactionBudgetChars: 100, now: () => 500 });
    const result = await agent.runTurn({ userText: 'Continue', credential });
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'Still here');
    assert.equal(requests.length, 2);
    assert.ok(!sessionLog.events.some((event) => event.type === 'compaction/summary'));
    assert.deepEqual(sessionLog.deriveMessages(), [
      { role: 'user', content: 'x'.repeat(200) },
      { role: 'assistant', content: 'y'.repeat(200) },
      { role: 'user', content: 'Continue' },
      { role: 'assistant', content: 'Still here' },
    ]);
  });

  it('does not summarize when history is under budget', async () => {
    const { stream, requests } = makeStream([{ events: [{ type: 'done', content: 'ok', toolCalls: [] }] }]);
    const { sessionLog, tools } = setupAgent(stream);
    seedPriorTurn(sessionLog, 'hello', 'hi');
    const agent = new TheiaAgent({ tools, stream, sessionLog, now: () => 500 });
    const result = await agent.runTurn({ userText: 'next', credential });
    assert.equal(result.status, 'completed');
    assert.equal(requests.length, 1);
    assert.ok(!sessionLog.events.some((event) => event.type === 'compaction/summary'));
  });
});
