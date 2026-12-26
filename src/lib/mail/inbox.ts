// Pure helpers for the Mail inbox list (filter, grouping, avatars, actions).
// Kept free of DOM/Svelte so node:test can exercise them directly.
import type { MailFolder, MailThreadSummary } from './api.js';

export type MailFilter = 'all' | 'unread' | 'starred' | 'attachments';
export type MailGroupId = 'needs' | 'starred' | 'updates' | 'all';

export type MailRow = MailThreadSummary & { messageId?: string };

export interface MailSection<T extends MailThreadSummary = MailThreadSummary> {
  id: MailGroupId;
  count: number;
  threads: T[];
}

const AVATAR_TINTS = ['green', 'blue', 'purple', 'pink', 'orange', 'gray'] as const;
export type MailAvatarTint = (typeof AVATAR_TINTS)[number];

/** Deterministic avatar tint from a sender name or address. */
export function mailAvatarTint(seed: string): MailAvatarTint {
  let hash = 0;
  for (const char of seed.trim().toLowerCase()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return AVATAR_TINTS[hash % AVATAR_TINTS.length];
}

export function mailAvatarTintClass(seed: string): string {
  return `mail-avatar--${mailAvatarTint(seed)}`;
}

/** Filter loaded threads client-side by quick filter and search text. */
export function filterMailThreads<T extends MailThreadSummary>(
  threads: T[],
  options: { query?: string; filter?: MailFilter } = {},
): T[] {
  const query = (options.query ?? '').trim().toLowerCase();
  const filter = options.filter ?? 'all';
  return threads.filter((thread) => {
    if (filter === 'unread' && !thread.unread) return false;
    if (filter === 'starred' && !thread.starred) return false;
    if (filter === 'attachments' && !thread.has_attachment) return false;
    if (!query) return true;
    const haystack = `${thread.from_name} ${thread.from_address} ${thread.subject} ${thread.snippet}`.toLowerCase();
    return haystack.includes(query);
  });
}

/**
 * Split threads into inbox sections. Unread mail is "Needs you", starred read
 * mail is "Starred", the rest is "Updates". With grouping off, one section.
 */
export function groupMailThreads<T extends MailThreadSummary>(threads: T[], grouped: boolean): MailSection<T>[] {
  if (!grouped) {
    return threads.length > 0 ? [{ id: 'all', count: threads.length, threads }] : [];
  }
  const buckets: Record<'needs' | 'starred' | 'updates', T[]> = {
    needs: [],
    starred: [],
    updates: [],
  };
  for (const thread of threads) {
    if (thread.unread) buckets.needs.push(thread);
    else if (thread.starred) buckets.starred.push(thread);
    else buckets.updates.push(thread);
  }
  const sections: MailSection<T>[] = [];
  for (const id of ['needs', 'starred', 'updates'] as const) {
    if (buckets[id].length > 0) sections.push({ id, count: buckets[id].length, threads: buckets[id] });
  }
  return sections;
}

/** 3x3 pixel mark shown next to a group label. */
export function groupMarkPattern(id: MailGroupId): boolean[] {
  switch (id) {
    case 'needs':
      return [true, false, true, false, true, false, true, true, true];
    case 'starred':
      return [true, true, true, false, true, false, true, false, true];
    case 'updates':
      return [false, true, false, true, true, true, true, false, true];
    default:
      return [false, true, false, true, true, true, false, true, false];
  }
}

/** Message id used by the idempotent actions endpoint for a thread row. */
export function mailThreadActionId(thread: MailRow): string {
  return thread.messageId ?? thread.id;
}

export function mailThreadActionIds(threads: MailRow[]): string[] {
  return threads.map(mailThreadActionId);
}

/** Folder label key for the sidebar and path header. */
export const MAIL_FOLDER_KEYS: Record<MailFolder, string> = {
  inbox: 'mail.folder_inbox',
  sent: 'mail.folder_sent',
  drafts: 'mail.folder_drafts',
  archive: 'mail.folder_archive',
  spam: 'mail.folder_spam',
  trash: 'mail.folder_trash',
};
