import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterMailThreads,
  groupMailThreads,
  groupMarkPattern,
  type MailRow,
  mailAvatarTint,
  mailAvatarTintClass,
  mailThreadActionId,
  mailThreadActionIds,
} from '../src/lib/mail/inbox.ts';

function thread(overrides: Partial<MailRow> = {}): MailRow {
  return {
    id: 't1',
    folder: 'inbox',
    subject: 'Subject',
    snippet: 'Snippet',
    from_name: 'Sender',
    from_address: 'sender@flaxia.app',
    date: '2026-01-01T00:00:00.000Z',
    unread: false,
    starred: false,
    has_attachment: false,
    message_count: 1,
    security: 'e2ee',
    ...overrides,
  };
}

test('filterMailThreads applies quick filters and search over decrypted fields', () => {
  const rows = [
    thread({ id: 'a', unread: true, from_name: 'Priya Raman', subject: 'Contract renewal' }),
    thread({ id: 'b', starred: true, from_name: 'Marco Bellini', subject: 'Partnership' }),
    thread({ id: 'c', has_attachment: true, from_name: 'Ledgerly', subject: 'Statement' }),
    thread({ id: 'd', from_address: 'security@flaxia.app', snippet: 'New sign-in' }),
  ];

  assert.deepEqual(
    filterMailThreads(rows).map((row) => row.id),
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(
    filterMailThreads(rows, { filter: 'unread' }).map((row) => row.id),
    ['a'],
  );
  assert.deepEqual(
    filterMailThreads(rows, { filter: 'starred' }).map((row) => row.id),
    ['b'],
  );
  assert.deepEqual(
    filterMailThreads(rows, { filter: 'attachments' }).map((row) => row.id),
    ['c'],
  );
  assert.deepEqual(
    filterMailThreads(rows, { query: 'sign-in' }).map((row) => row.id),
    ['d'],
  );
  assert.deepEqual(
    filterMailThreads(rows, { query: 'priya' }).map((row) => row.id),
    ['a'],
  );
  assert.deepEqual(filterMailThreads(rows, { query: 'priya', filter: 'starred' }), []);
});

test('groupMailThreads splits into Needs you, Starred and Updates', () => {
  const rows = [
    thread({ id: 'read1' }),
    thread({ id: 'unread1', unread: true }),
    thread({ id: 'starred1', starred: true }),
    thread({ id: 'unread-starred', unread: true, starred: true }),
    thread({ id: 'read2' }),
  ];
  const sections = groupMailThreads(rows, true);
  assert.deepEqual(
    sections.map((section) => ({ id: section.id, count: section.count })),
    [
      { id: 'needs', count: 2 },
      { id: 'starred', count: 1 },
      { id: 'updates', count: 2 },
    ],
  );
  assert.deepEqual(
    sections[0].threads.map((row) => row.id),
    ['unread1', 'unread-starred'],
  );
  assert.deepEqual(
    sections[1].threads.map((row) => row.id),
    ['starred1'],
  );
  assert.deepEqual(
    sections[2].threads.map((row) => row.id),
    ['read1', 'read2'],
  );

  const ungrouped = groupMailThreads(rows, false);
  assert.equal(ungrouped.length, 1);
  assert.equal(ungrouped[0].id, 'all');
  assert.equal(ungrouped[0].count, rows.length);
  assert.deepEqual(groupMailThreads([], true), []);
});

test('group marks are 3x3 patterns unique per group', () => {
  for (const id of ['needs', 'starred', 'updates', 'all'] as const) {
    const pattern = groupMarkPattern(id);
    assert.equal(pattern.length, 9);
    assert.equal(pattern.filter(Boolean).length > 0, true);
  }
  assert.notDeepEqual(groupMarkPattern('needs'), groupMarkPattern('starred'));
});

test('mail avatar tints are deterministic and mapped to CSS classes', () => {
  assert.equal(mailAvatarTint('Priya Raman'), mailAvatarTint('priya raman'));
  assert.equal(mailAvatarTintClass('Priya Raman'), `mail-avatar--${mailAvatarTint('Priya Raman')}`);
  const tints = new Set(['Priya', 'Marco', 'Ledgerly', 'Security team', 'Aiko', 'Tom', 'Orbit'].map(mailAvatarTint));
  assert.equal(tints.size > 1, true, 'different senders should not all share one tint');
});

test('thread action ids prefer the latest message id', () => {
  const rows = [thread({ id: 't1', messageId: 'm1' }), thread({ id: 't2' })];
  assert.equal(mailThreadActionId(rows[0]), 'm1');
  assert.equal(mailThreadActionId(rows[1]), 't2');
  assert.deepEqual(mailThreadActionIds(rows), ['m1', 't2']);
});
