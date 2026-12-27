// Theia event-sourced session log: monotonic seq, derivation, snapshots.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SessionLog, THEIA_SESSION_FORMAT_VERSION } from '../src/lib/theia/events.ts';

describe('SessionLog', () => {
  it('assigns monotonic seq and timestamps and returns read copies', () => {
    let now = 100;
    const log = new SessionLog({ now: () => (now += 1) });
    const first = log.append({ type: 'turn/start', turnId: 't1' });
    const second = log.append({ type: 'user/message', text: 'hello' });
    assert.equal(first.seq, 1);
    assert.equal(second.seq, 2);
    assert.equal(first.at, 101);
    assert.equal(second.at, 102);
    assert.equal(log.seq, 2);
    const copy = log.events;
    copy.pop();
    assert.equal(log.events.length, 2);
  });

  it('derives user, assistant and correlated tool messages', () => {
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({ type: 'user/message', text: 'run it' });
    log.append({ type: 'assistant/message', text: 'working', usage: { inputTokens: 3, outputTokens: 2 } });
    log.append({
      type: 'tool/call',
      callId: 'c1',
      tool: 'run_command',
      args: { command: 'echo hi' },
      operationId: 'op1',
    });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'run_command',
      output: { exitCode: 0 },
      meta: { cached: false },
    });
    log.append({
      type: 'approval/asked',
      approvalId: 'a1',
      tool: 'run_command',
      actionKind: 'execute',
      summary: 'run',
      argsPreview: '{}',
      contentHash: 'h',
    });
    log.append({ type: 'approval/decided', approvalId: 'a1', decision: 'allow-once' });
    log.append({ type: 'receipt', operationId: 'op1', tool: 'run_command', argsHash: 'h', status: 'succeeded' });
    log.append({ type: 'turn/end', turnId: 't1' });

    const messages = log.deriveMessages();
    assert.deepEqual(messages[0], { role: 'user', content: 'run it' });
    assert.deepEqual(messages[1], {
      role: 'assistant',
      content: 'working',
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    assert.deepEqual(messages[2], {
      role: 'assistant',
      content: '',
      toolCalls: [{ callId: 'c1', tool: 'run_command', args: { command: 'echo hi' }, operationId: 'op1' }],
    });
    assert.deepEqual(messages[3], {
      role: 'tool',
      callId: 'c1',
      tool: 'run_command',
      args: { command: 'echo hi' },
      output: { exitCode: 0 },
      meta: { cached: false },
    });
    assert.equal(messages.length, 4);
  });

  it('records assistant toolCalls once and skips duplicate synthetic tool calls', () => {
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'user/message', text: 'run' });
    log.append({
      type: 'assistant/message',
      text: '',
      toolCalls: [{ callId: 'c1', tool: 'run_command', args: { command: 'ls' } }],
    });
    log.append({
      type: 'tool/call',
      callId: 'c1',
      tool: 'run_command',
      args: { command: 'ls' },
      operationId: 'c1',
    });
    log.append({ type: 'tool/result', callId: 'c1', tool: 'run_command', output: { exitCode: 0 } });
    const messages = log.deriveMessages();
    assert.deepEqual(messages, [
      { role: 'user', content: 'run' },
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
    const assistant = messages[1];
    assert.equal(assistant.role, 'assistant');
    if (assistant.role === 'assistant') assistant.toolCalls?.pop();
    const again = log.deriveMessages();
    const againAssistant = again[1];
    assert.equal(againAssistant.role, 'assistant');
    if (againAssistant.role === 'assistant') assert.equal(againAssistant.toolCalls?.length, 1);
  });

  it('keeps an orphan tool result with its own tool name', () => {
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'tool/result', callId: 'c9', tool: 'search', output: 'ok', isError: true });
    assert.deepEqual(log.deriveMessages(), [
      { role: 'tool', callId: 'c9', tool: 'search', output: 'ok', isError: true },
    ]);
  });

  it('snapshots with a format version and restores monotonically', () => {
    const log = new SessionLog({ now: () => 5 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({ type: 'user/message', text: 'hi' });
    const snapshot = log.toSnapshot();
    assert.equal(snapshot.formatVersion, THEIA_SESSION_FORMAT_VERSION);
    assert.equal(snapshot.formatVersion, 1);
    assert.equal(snapshot.events.length, 2);

    const restored = SessionLog.fromSnapshot(snapshot, { now: () => 9 });
    assert.equal(restored.seq, 2);
    const next = restored.append({ type: 'turn/end', turnId: 't1' });
    assert.equal(next.seq, 3);
    assert.equal(restored.events.length, 3);
  });

  it('rejects wrong format versions and non-monotonic snapshots', () => {
    assert.throws(
      () => SessionLog.fromSnapshot({ formatVersion: 2, events: [] }),
      /Unsupported Theia session format version/,
    );
    assert.throws(() => SessionLog.fromSnapshot(null), /Invalid Theia session snapshot/);
    assert.throws(
      () =>
        SessionLog.fromSnapshot({
          formatVersion: 1,
          events: [
            { type: 'turn/start', turnId: 't1', seq: 2, at: 1 },
            { type: 'turn/end', turnId: 't1', seq: 1, at: 2 },
          ],
        }),
      /Invalid Theia session event sequence/,
    );
  });
});
