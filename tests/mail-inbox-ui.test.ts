// UI contract guard for the redesigned Mail inbox (three-pane shell, grouping,
// selection, inline thread panel). Keeps the classes the browser suite and
// future refactors rely on visible in one place.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('mail page renders the sidebar, list table and inline panel', () => {
  const page = read('src/lib/svelte/MailPage.svelte');
  assert.match(page, /class="mail-side"/);
  assert.match(page, /mail-folder-tabs/);
  assert.match(page, /class="mail-table"/);
  assert.match(page, /class="mail-bulk"/);
  assert.match(page, /mail-thread-row/);
  assert.match(page, /MailThreadPage/);
  assert.match(page, /panel\s*\n?\s*onClose=/);
  assert.match(page, /groupMailThreads/);
  assert.match(page, /filterMailThreads/);
  assert.match(page, /mail-switch/);
  assert.match(page, /mail-menu/);
});

test('thread page supports the inline panel mode', () => {
  const page = read('src/lib/svelte/MailThreadPage.svelte');
  assert.match(page, /mail-thread-page--panel/);
  assert.match(page, /mail-panel-head/);
  assert.match(page, /mail-panel-tools/);
  assert.match(page, /onclick=\{closePanel\}/);
  assert.match(page, /mail-reply-card/);
});

test('mail stylesheet defines the inbox table, panel and bulk bar without raw colours', () => {
  const css = read('src/styles/redesign/mail.css');
  for (const selector of [
    '.mail-page--panel',
    '.mail-table__head',
    '.mail-group-row',
    '.mail-group__mark',
    '.mail-bulk',
    '.mail-panel-head',
    '.mail-switch__track',
    '.mail-reply-card',
  ]) {
    assert.ok(css.includes(selector), `mail.css is missing ${selector}`);
  }
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'mail.css must use design tokens, not hex literals');
  assert.doesNotMatch(css, /\brgba?\(/, 'mail.css must use design tokens, not rgb literals');
});

test('new mail inbox keys exist in both locales', () => {
  const en = JSON.parse(read('public/locales/en.json')) as Record<string, string>;
  const ja = JSON.parse(read('public/locales/ja.json')) as Record<string, string>;
  const keys = [
    'mail.new_mail',
    'mail.filter',
    'mail.filter_all',
    'mail.filter_starred',
    'mail.filter_attachments',
    'mail.filter_empty_title',
    'mail.filter_empty_desc',
    'mail.group_inbox',
    'mail.group_needs',
    'mail.group_starred',
    'mail.group_updates',
    'mail.selected',
    'mail.select_all',
    'mail.select_thread',
    'mail.bulk_actions',
    'mail.mark_read',
    'mail.clear_selection',
    'mail.load_more',
    'mail.col_message',
    'mail.col_label',
    'mail.col_received',
    'mail.tag_e2ee',
    'mail.tag_at_rest',
    'mail.tag_tls',
    'mail.has_attachment',
    'mail.draft_badge',
    'mail.message_view',
    'mail.open_full',
    'mail.close',
    'mail.reply_to_placeholder',
  ];
  for (const key of keys) {
    assert.ok(en[key], `en.json is missing ${key}`);
    assert.ok(ja[key], `ja.json is missing ${key}`);
  }
});
