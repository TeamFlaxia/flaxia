import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SessionLog, type TheiaSessionSnapshot } from '../src/lib/theia/events.ts';
import type { TheiaThreadMeta } from '../src/lib/theia/session-store.ts';
import {
  buildThreadJsonExport,
  buildThreadMarkdownExport,
  DEFAULT_THREAD_TITLE,
  deriveThreadPreview,
  deriveThreadTitle,
  suggestForkTitle,
  threadExportFilename,
} from '../src/lib/theia/thread-export.ts';

function snapshotOf(log: SessionLog): TheiaSessionSnapshot {
  return log.toSnapshot();
}

function meta(overrides: Partial<TheiaThreadMeta> = {}): TheiaThreadMeta {
  return {
    id: 'th_12345678-abcd',
    title: 'Project plan',
    createdAt: 1700000000000,
    updatedAt: 1700000005000,
    archived: false,
    preview: 'Latest message',
    ...overrides,
  };
}

describe('thread title and preview helpers', () => {
  it('derives the title from the first user message', () => {
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'assistant/message', text: 'Welcome' });
    log.append({ type: 'user/message', text: '  Build   me\n a plan for the\nTheia threads  ' });
    log.append({ type: 'user/message', text: 'Second question' });
    assert.equal(deriveThreadTitle(log.events), 'Build me a plan for the Theia threads');
  });

  it('falls back when there is no user message and truncates long titles', () => {
    const empty = new SessionLog({ now: () => 1 });
    assert.equal(deriveThreadTitle(empty.events), DEFAULT_THREAD_TITLE);
    assert.equal(deriveThreadTitle(empty.events, 'Fallback'), 'Fallback');

    const long = new SessionLog({ now: () => 1 });
    long.append({
      type: 'user/message',
      text: 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo',
    });
    const title = deriveThreadTitle(long.events, DEFAULT_THREAD_TITLE, 20);
    assert.equal(title.length, 20);
    assert.equal(title.endsWith('…'), true);
    assert.equal(title, 'Alpha bravo charlie…');
  });

  it('derives the preview from the latest message', () => {
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'user/message', text: 'Old prompt' });
    log.append({ type: 'assistant/message', text: '  Latest   assistant response  ' });
    log.append({ type: 'tool/call', callId: 'c1', tool: 'read_file', args: {} });
    assert.equal(deriveThreadPreview(log.events), 'Latest assistant response');
    assert.equal(deriveThreadPreview(log.events, 10), 'Latest as…');
    assert.equal(deriveThreadPreview([]), '');
  });

  it('suggests fork titles and safe filenames', () => {
    assert.equal(suggestForkTitle('Project plan'), 'Project plan (copy)');
    assert.equal(suggestForkTitle('   '), 'Main chat (copy)');
    assert.equal(suggestForkTitle('Project plan', ' のコピー'), 'Project plan のコピー');
    assert.equal(threadExportFilename(meta(), 'json'), 'project-plan-5678abcd.json');
    assert.equal(threadExportFilename(meta(), 'md'), 'project-plan-5678abcd.md');
    assert.equal(threadExportFilename(meta({ title: '   ', id: '???' }), 'json'), 'main-chat-thread.json');
  });
});

describe('thread exports', () => {
  const log = new SessionLog({ now: () => 1 });
  log.append({ type: 'turn/start', turnId: 'turn-1' });
  log.append({ type: 'user/message', text: 'Read the README' });
  log.append({ type: 'assistant/message', text: 'Let me check.' });
  log.append({ type: 'tool/call', callId: 'c1', tool: 'read_file', args: { path: 'README.md' } });
  log.append({
    type: 'tool/result',
    callId: 'c1',
    tool: 'read_file',
    output: { content: '# Flaxia' },
    isError: false,
  });
  log.append({ type: 'turn/end', turnId: 'turn-1', reason: 'completed' });

  it('exports JSON with thread metadata and a valid snapshot', () => {
    const exported = buildThreadJsonExport({
      meta: meta(),
      snapshot: snapshotOf(log),
      exportedAt: 1700000010000,
    });
    const parsed = JSON.parse(exported) as {
      exportedAt: string;
      thread: { id: string; title: string; archived: boolean };
      snapshot: TheiaSessionSnapshot;
    };
    assert.equal(parsed.exportedAt, '2023-11-14T22:13:30.000Z');
    assert.equal(parsed.thread.id, 'th_12345678-abcd');
    assert.equal(parsed.thread.title, 'Project plan');
    assert.equal(parsed.thread.archived, false);
    assert.equal(parsed.snapshot.formatVersion, 1);
    assert.equal(parsed.snapshot.events.length, log.events.length);
    assert.equal(SessionLog.fromSnapshot(parsed.snapshot).events.length, 6);
  });

  it('exports Markdown with thread metadata, messages and tool details', () => {
    const markdown = buildThreadMarkdownExport({
      meta: meta({ archived: true }),
      snapshot: snapshotOf(log),
      exportedAt: 1700000010000,
    });
    assert.match(markdown, /^# Project plan\n/);
    assert.match(markdown, /- Archived: yes/);
    assert.match(markdown, /\*\*You\*\*\n\nRead the README/);
    assert.match(markdown, /\*\*Theia\*\*\n\nLet me check\./);
    assert.match(markdown, /\*\*Tool: read_file\*\* \(ok\)/);
    assert.match(markdown, /README\.md/);
    assert.match(markdown, /# Flaxia/);
  });

  it('exports an empty-thread placeholder', () => {
    const markdown = buildThreadMarkdownExport({
      meta: meta({ title: '' }),
      snapshot: { formatVersion: 1, events: [] },
      exportedAt: 0,
    });
    assert.match(markdown, /^# Main chat/);
    assert.match(markdown, /_No messages\._/);
  });
});
