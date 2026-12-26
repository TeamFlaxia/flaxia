import { formatCount } from '../format.ts';

/**
 * Shared mention/tag suggestion logic for PostComposer and ReplyComposer.
 *
 * The two composers previously each implemented token parsing, debounced
 * fetching, and response mapping with divergent shapes (and divergent bug
 * fixes). This module owns the pure parts — parsing the active @/# token at
 * the caret and fetching/normalizing suggestions — while each composer keeps
 * its own rendering, positioning, and selection state.
 */

export type MentionToken =
  | { kind: 'user'; query: string; start: number; length: number }
  | { kind: 'remote'; username: string; domain: string; start: number; length: number }
  | { kind: 'tag'; query: string; start: number; length: number };

export interface MentionSuggestion {
  key: string;
  kind: 'user' | 'remote' | 'tag';
  /** Bare value inserted after the @/# prefix (no prefix, no leading @). */
  value: string;
  display: string;
  sub: string;
  avatarKey?: string | null;
  avatarUrl?: string | null;
}

/**
 * Parse the @mention or #tag token ending exactly at the caret.
 * A second '@' switches to a cross-instance handle (`@user@domain`).
 */
export function parseMentionToken(beforeCaret: string): MentionToken | null {
  const remote = beforeCaret.match(/@([a-zA-Z0-9_]{1,30})@([a-zA-Z0-9.-]*)$/);
  if (remote) {
    return {
      kind: 'remote',
      username: remote[1],
      domain: remote[2],
      start: beforeCaret.length - remote[0].length,
      length: remote[0].length,
    };
  }
  const at = beforeCaret.match(/@([a-zA-Z0-9_]*)$/);
  if (at) {
    return { kind: 'user', query: at[1], start: beforeCaret.length - at[0].length, length: at[0].length };
  }
  const tag = beforeCaret.match(/#([^\s]*)$/);
  if (tag) {
    return { kind: 'tag', query: tag[1], start: beforeCaret.length - tag[0].length, length: tag[0].length };
  }
  return null;
}

export interface FetchMentionOptions {
  /** Query used when a bare '@' has no local username yet (PostComposer passes 'a'). */
  emptyUserQuery?: string;
}

/**
 * Fetch suggestions for a parsed token. Returns [] on any non-OK response so
 * a failed lookup closes the dropdown instead of leaving stale items.
 * Network errors throw for the caller to handle.
 */
export async function fetchMentionSuggestions(
  token: MentionToken,
  options: FetchMentionOptions = {},
): Promise<MentionSuggestion[]> {
  if (token.kind === 'remote') {
    const handleQuery = `@${token.username}@${token.domain}`;
    const res = await fetch(`/api/remote/lookup?q=${encodeURIComponent(handleQuery)}`, {
      credentials: 'include',
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      handle?: string;
      displayName?: string | null;
      avatarUrl?: string | null;
    };
    const handle = (payload.handle ?? handleQuery).replace(/^@/, '');
    return [
      {
        key: `remote:${handle}`,
        kind: 'remote',
        value: handle,
        display: payload.displayName || `@${handle}`,
        sub: `@${handle}`,
        avatarUrl: payload.avatarUrl ?? null,
      },
    ];
  }

  if (token.kind === 'user') {
    const query = token.query || options.emptyUserQuery || '';
    const res = await fetch(`/api/search?type=users&q=${encodeURIComponent(query)}&limit=5`, {
      credentials: 'include',
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      results?: Array<{ username: string; display_name: string; avatar_key: string | null }>;
    };
    return (payload.results ?? []).map((u) => ({
      key: `user:${u.username}`,
      kind: 'user' as const,
      value: u.username,
      display: u.display_name || u.username,
      sub: `@${u.username}`,
      avatarKey: u.avatar_key,
    }));
  }

  const res = await fetch(`/api/tags/suggest?q=${encodeURIComponent(token.query)}&limit=5`);
  if (!res.ok) return [];
  const data = (await res.json()) as
    | Array<{ tag: string; count: number }>
    | { tags?: Array<{ tag: string; count: number }> };
  const tags = Array.isArray(data) ? data : (data.tags ?? []);
  return tags.map((item) => ({
    key: `tag:${item.tag}`,
    kind: 'tag' as const,
    value: item.tag,
    display: `#${item.tag}`,
    sub: formatCount(item.count),
  }));
}
