// Theia chat transcript grouping: user/assistant bubbles stay in order while
// tool and approval log entries fold into their assistant group or a standalone
// logs-only group.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupTheiaTranscriptEntries, type TheiaTranscriptEntry } from '../src/lib/theia/chat-transcript.ts';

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
