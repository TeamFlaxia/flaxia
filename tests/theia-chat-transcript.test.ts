// Theia chat transcript grouping and thinking timeline: user/assistant bubbles
// stay in order while tool and approval log entries fold into their assistant
// group or a standalone logs-only group, then render as concise timeline items.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTheiaTranscript,
  groupTheiaTranscriptEntries,
  type TheiaTranscriptEntry,
} from '../src/lib/theia/chat-transcript.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import { buildTheiaThinkingItems } from '../src/lib/theia/thinking-timeline.ts';

function entry(key: string, role: TheiaTranscriptEntry['role']): TheiaTranscriptEntry {
  return { key, role, labelKey: `theia.${role}`, text: key };
}

describe('groupTheiaTranscriptEntries', () => {
  it('keeps user and assistant entries as ordered groups', () => {
    const groups = groupTheiaTranscriptEntries([
      entry('u1', 'user'),
      entry('a1', 'assistant'),
      entry('u2', 'user'),
      entry('a2', 'assistant'),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.key, group.entry?.role]),
      [
        ['u1', 'user'],
        ['a1', 'assistant'],
        ['u2', 'user'],
        ['a2', 'assistant'],
      ],
    );
    assert.ok(groups.every((group) => group.logs.length === 0));
  });

  it('attaches tool and approval logs to the next assistant entry', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), tool, approval, entry('a1', 'assistant')]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.entry?.key, 'u1');
    assert.deepEqual(groups[0]?.logs, []);
    assert.equal(groups[1]?.entry?.key, 'a1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('folds trailing logs into the last assistant group', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), entry('a1', 'assistant'), tool, approval]);
    assert.equal(groups.length, 2);
    assert.equal(groups[1]?.entry?.key, 'a1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('creates a logs-only group for trailing logs after a user entry', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), tool, approval]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.entry?.key, 'u1');
    assert.equal(groups[1]?.entry, null);
    assert.equal(groups[1]?.key, 'logs:t1+p1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('flushes pending logs into a logs-only group before a consecutive user entry', () => {
    const tool = entry('t1', 'tool');
    const groups = groupTheiaTranscriptEntries([
      entry('u1', 'user'),
      entry('a1', 'assistant'),
      tool,
      entry('u2', 'user'),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.key, group.entry?.role ?? null, group.logs.map((log) => log.key)]),
      [
        ['u1', 'user', []],
        ['a1', 'assistant', []],
        ['logs:t1', null, ['t1']],
        ['u2', 'user', []],
      ],
    );
  });

  it('returns no groups for empty input and stays deterministic', () => {
    assert.deepEqual(groupTheiaTranscriptEntries([]), []);
    const entries = [entry('u1', 'user'), entry('t1', 'tool'), entry('a1', 'assistant')];
    assert.deepEqual(groupTheiaTranscriptEntries(entries), groupTheiaTranscriptEntries(entries));
  });
});

describe('buildTheiaThinkingItems', () => {
  it('maps tool logs to concise pending/ok/error timeline items and appends done', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: '1', role: 'tool', labelKey: 'theia.tool', text: 'run_command', status: 'pending' },
      { key: '2', role: 'tool', labelKey: 'theia.tool', text: 'read_file', status: 'ok' },
      { key: '3', role: 'tool', labelKey: 'theia.tool', text: 'write_file', status: 'error', isError: true },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      {
        key: '1',
        kind: 'tool',
        labelKey: 'theia.running_tool_name',
        params: { tool: 'run_command' },
        status: 'pending',
      },
      { key: '2', kind: 'tool', labelKey: 'theia.tool_ran', params: { tool: 'read_file' }, status: 'ok' },
      {
        key: '3',
        kind: 'tool',
        labelKey: 'theia.tool_failed',
        params: { tool: 'write_file' },
        status: 'error',
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });

  it('maps approvals to approval items with status derived from the decision', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 'p1',
        role: 'approval',
        labelKey: 'theia.approval',
        text: 'write_file: overwrite',
        decision: 'allow-once',
      },
      { key: 'p2', role: 'approval', labelKey: 'theia.approval', text: 'run: rm', decision: 'deny' },
      { key: 'p3', role: 'approval', labelKey: 'theia.approval', text: 'pending' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs, { running: true }), [
      { key: 'p1', kind: 'approval', labelKey: 'theia.approval', status: 'ok' },
      { key: 'p2', kind: 'approval', labelKey: 'theia.approval', status: 'error' },
      { key: 'p3', kind: 'approval', labelKey: 'theia.approval', status: 'pending' },
    ]);
  });

  it('adds a pending thinking step while running with no logs or active thinking', () => {
    const step = { key: 'step:thinking', kind: 'step', labelKey: 'theia.thinking_phase', status: 'pending' };
    assert.deepEqual(buildTheiaThinkingItems([], { running: true }), [step]);
    assert.deepEqual(buildTheiaThinkingItems([], { running: true, thinking: true }), [step]);

    const pendingTool: TheiaTranscriptEntry = {
      key: 't1',
      role: 'tool',
      labelKey: 'theia.tool',
      text: 'run_command',
      status: 'pending',
    };
    const toolItem = {
      key: 't1',
      kind: 'tool',
      labelKey: 'theia.running_tool_name',
      params: { tool: 'run_command' },
      status: 'pending',
    };
    assert.deepEqual(buildTheiaThinkingItems([pendingTool], { running: true }), [toolItem]);
    assert.deepEqual(buildTheiaThinkingItems([pendingTool], { running: true, thinking: true }), [toolItem, step]);
  });

  it('ends completed timelines with a done item', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 't1', role: 'tool', labelKey: 'theia.tool', text: 'run_command', status: 'ok' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      { key: 't1', kind: 'tool', labelKey: 'theia.tool_ran', params: { tool: 'run_command' }, status: 'ok' },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });

  it('uses subagent labels for spawn_subagent tool statuses', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 's1', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'pending' },
      { key: 's2', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'ok' },
      {
        key: 's3',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'error',
        isError: true,
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs, { running: true }), [
      { key: 's1', kind: 'tool', labelKey: 'theia.subagent_running', status: 'pending' },
      { key: 's2', kind: 'tool', labelKey: 'theia.subagent_ran', status: 'ok' },
      { key: 's3', kind: 'tool', labelKey: 'theia.subagent_failed', status: 'error' },
    ]);
  });

  it('appends child subagent steps after the spawn item and keeps done last', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'ok',
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            { tool: 'run_command', status: 'ok' },
            { tool: 'read_file', status: 'error' },
          ],
        },
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      { key: 't1', kind: 'tool', labelKey: 'theia.subagent_ran', status: 'ok' },
      {
        key: 't1:sub0',
        kind: 'step',
        labelKey: 'theia.tool_ran',
        params: { tool: 'run_command' },
        status: 'ok',
      },
      {
        key: 't1:sub1',
        kind: 'step',
        labelKey: 'theia.tool_failed',
        params: { tool: 'read_file' },
        status: 'error',
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
    const live = buildTheiaThinkingItems(logs, { running: true });
    assert.deepEqual(
      live.map((item) => item.key),
      ['t1', 't1:sub0', 't1:sub1'],
    );
  });

  it('adds no child steps when subagent metadata is absent', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 't1', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'ok' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      { key: 't1', kind: 'tool', labelKey: 'theia.subagent_ran', status: 'ok' },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });
});

describe('buildTheiaTranscript subagent meta', () => {
  it('attaches parsed subagent metadata to the paired tool entry', () => {
    const log = new SessionLog();
    log.append({ type: 'tool/call', callId: 'c1', tool: 'spawn_subagent', args: { task: 'do it' }, at: 100 });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'spawn_subagent',
      output: 'ok',
      at: 200,
      meta: {
        subagent: {
          depth: 1.9,
          status: 'completed',
          steps: [{ tool: 'run_command', status: 'ok' }],
        },
      },
    });
    const entries = buildTheiaTranscript(log.events);
    const toolEntries = entries.filter((item) => item.role === 'tool');
    assert.equal(toolEntries.length, 1);
    assert.equal(toolEntries[0]?.status, 'ok');
    assert.deepEqual(toolEntries[0]?.subagent, {
      depth: 1,
      status: 'completed',
      steps: [{ tool: 'run_command', status: 'ok' }],
    });
  });

  it('carries subagent metadata on standalone tool/result entries', () => {
    const log = new SessionLog();
    log.append({
      type: 'tool/result',
      callId: 'c2',
      tool: 'spawn_subagent',
      output: 'done',
      at: 300,
      meta: { subagent: { depth: 1, status: 'max-steps', steps: [] } },
    });
    const entry = buildTheiaTranscript(log.events).find((item) => item.role === 'tool');
    assert.deepEqual(entry?.subagent, { depth: 1, status: 'max-steps', steps: [] });
  });

  it('ignores malformed subagent meta and caps retained steps at 32', () => {
    const log = new SessionLog();
    log.append({
      type: 'tool/result',
      callId: 'bad1',
      tool: 'spawn_subagent',
      output: 'x',
      at: 1,
      meta: { subagent: { depth: Number.NaN, status: 'completed', steps: [] } },
    });
    log.append({
      type: 'tool/result',
      callId: 'bad2',
      tool: 'spawn_subagent',
      output: 'x',
      at: 2,
      meta: { subagent: { depth: 1, status: 'completed', steps: 'nope' } },
    });
    const steps = Array.from({ length: 40 }, (_, index) => ({
      tool: `tool_${index}`,
      status: index === 0 ? 'weird' : 'ok',
    }));
    log.append({
      type: 'tool/result',
      callId: 'c3',
      tool: 'spawn_subagent',
      output: 'x',
      at: 3,
      meta: { subagent: { depth: 1, status: 'completed', steps } },
    });
    const toolEntries = buildTheiaTranscript(log.events).filter((item) => item.role === 'tool');
    assert.equal(toolEntries.length, 3);
    assert.equal(toolEntries[0]?.subagent, undefined);
    assert.equal(toolEntries[1]?.subagent, undefined);
    assert.equal(toolEntries[2]?.subagent?.steps.length, 32);
    assert.equal(toolEntries[2]?.subagent?.steps[0]?.tool, 'tool_1');
    assert.ok(toolEntries[2]?.subagent?.steps.every((step) => step.status === 'ok'));
  });
});

describe('buildTheiaTranscript turn durations', () => {
  it('annotates assistant entries with elapsedMs between turn/start and turn/end', () => {
    const log = new SessionLog();
    log.append({ type: 'turn/start', turnId: 't1', at: 1000 });
    log.append({ type: 'user/message', text: 'first', at: 1100 });
    log.append({ type: 'tool/call', callId: 'c1', tool: 'run_command', args: {}, at: 1200 });
    log.append({ type: 'tool/result', callId: 'c1', tool: 'run_command', output: 'ok', at: 1300 });
    log.append({ type: 'assistant/message', text: 'done', at: 2000 });
    log.append({ type: 'turn/end', turnId: 't1', at: 8500 });
    log.append({ type: 'turn/start', turnId: 't2', at: 9000 });
    log.append({ type: 'assistant/message', text: 'again', at: 9500 });
    log.append({ type: 'turn/end', turnId: 't2', at: 11000 });

    const entries = buildTheiaTranscript(log.events);
    const assistants = entries.filter((item) => item.role === 'assistant');
    assert.deepEqual(
      assistants.map((item) => [item.text, item.elapsedMs]),
      [
        ['done', 7500],
        ['again', 2000],
      ],
    );
    assert.equal(entries.find((item) => item.role === 'user')?.elapsedMs, undefined);
    assert.equal(entries.find((item) => item.role === 'tool')?.elapsedMs, undefined);
  });

  it('clamps negative durations and leaves turns without an end unannotated', () => {
    const log = new SessionLog();
    log.append({ type: 'turn/start', turnId: 't1', at: 5000 });
    log.append({ type: 'assistant/message', text: 'clamped', at: 5100 });
    log.append({ type: 'turn/end', turnId: 't1', at: 4000 });
    log.append({ type: 'turn/start', turnId: 't2', at: 6000 });
    log.append({ type: 'assistant/message', text: 'open', at: 6100 });

    const entries = buildTheiaTranscript(log.events);
    assert.equal(entries.find((item) => item.text === 'clamped')?.elapsedMs, 0);
    assert.equal(entries.find((item) => item.text === 'open')?.elapsedMs, undefined);
  });
});
