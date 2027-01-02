import type { FederationEnv } from '../lib/activitypub/fetch.ts';
import { enrichPostsWithAttachments } from '../lib/attachments';
import { canSeePollResults, filterPollOptionCounts, isPollExpired } from '../lib/polls.ts';
import { batchGetFreshAndBookmarkStatus } from './helpers';
import { visibilityFilter } from './routes/posts/helpers.ts';
import type { PollOptionRow, PollRow, PostRow } from './types';

/**
 * Feed-shaped enrichment shared by the timeline, search, and any other endpoint
 * that returns posts rendered with PostCard. Keeping this in one place prevents
 * search results from drifting from the timeline (missing reactions, quotes,
 * polls, fresh/bookmark state, or attachments).
 */
export async function enrichPostsForFeed(
  posts: PostRow[],
  db: D1Database,
  currentUserId?: string | null,
  env?: FederationEnv | null,
): Promise<void> {
  if (posts.length === 0) return;

  await Promise.all([
    (async () => {
      if (!currentUserId) return;
      const postIds = posts.map((post) => String(post.id));
      const { freshed, reloaded, bookmarked } = await batchGetFreshAndBookmarkStatus(db, currentUserId, postIds);
      for (const post of posts) {
        post.is_freshed = freshed.has(String(post.id));
        post.is_reloaded = reloaded.has(String(post.id));
        post.is_bookmarked = bookmarked.has(String(post.id));
      }
    })(),
    enrichPostsWithPolls(posts, db, currentUserId),
    enrichPostsWithQuotes(posts, db, currentUserId),
    enrichPostsWithAttachments(posts, db),
    enrichPostsWithReactions(posts, db, currentUserId),
  ]);
}

export async function enrichPostsWithPolls(
  posts: PostRow[],
  db: D1Database,
  currentUserId?: string | null,
): Promise<void> {
  if (posts.length === 0) return;
  const postIds = posts.map((p) => p.id);
  const placeholders = postIds.map(() => '?').join(',');
  const pollsResult = await db
    .prepare(`SELECT * FROM polls WHERE post_id IN (${placeholders})`)
    .bind(...postIds)
    .all<PollRow>();

  if (!pollsResult.success || pollsResult.results.length === 0) return;

  const pollMap = new Map<string, PollRow>();
  for (const poll of pollsResult.results) {
    pollMap.set(poll.post_id, poll);
  }

  const pollIds = pollsResult.results.map((p: PollRow) => p.id);
  const optPlaceholders = pollIds.map(() => '?').join(',');

  // Parallelize poll options and user votes queries
  const [optsResult, votesResult] = await Promise.all([
    db
      .prepare(`SELECT * FROM poll_options WHERE poll_id IN (${optPlaceholders}) ORDER BY rowid`)
      .bind(...pollIds)
      .all<PollOptionRow>(),
    currentUserId
      ? db
          .prepare(`SELECT poll_id, option_id FROM poll_votes WHERE poll_id IN (${optPlaceholders}) AND user_id = ?`)
          .bind(...pollIds, currentUserId)
          .all<{ poll_id: string; option_id: string }>()
      : Promise.resolve({ success: true, results: [] as Array<{ poll_id: string; option_id: string }> }),
  ]);

  const optsByPoll = new Map<string, PollOptionRow[]>();
  if (optsResult.success) {
    for (const opt of optsResult.results) {
      const pid = opt.poll_id;
      if (!optsByPoll.has(pid)) optsByPoll.set(pid, []);
      optsByPoll.get(pid)!.push(opt);
    }
  }

  const userVotes = new Map<string, string>();
  if (votesResult.success) {
    for (const v of votesResult.results) {
      userVotes.set(v.poll_id, v.option_id);
    }
  }

  for (const post of posts) {
    const poll = pollMap.get(post.id);
    if (poll) {
      const endsAt = poll.ends_at || null;
      const expired = isPollExpired(endsAt);
      const userVote = userVotes.get(poll.id) || null;
      const options = filterPollOptionCounts(
        optsByPoll.get(poll.id) || [],
        canSeePollResults(Boolean(userVote), expired),
      );
      post.poll = {
        id: poll.id,
        question: poll.question,
        multipleChoice: !!poll.multiple_choice,
        endsAt,
        imageKey: poll.image_key ?? null,
        options,
        userVote,
        expired,
      };
    }
  }
}

/** Quoted post row: the SELECT shape plus an index signature for enrichment. */
type QuotedPostRow = {
  id: string;
  status: string;
  hidden: number | null;
  [key: string]: unknown;
};

/**
 * Batch-fetch quoted posts referenced by the given posts and attach them as
 * `quoted_post`. Only embeds 1 level deep (never recurses) to avoid infinite
 * nesting. Deleted/hidden/absent quoted posts are set to null so the client can
 * render a "post unavailable" placeholder. The same is true for private/direct
 * quotes the viewer may not read: a public post must not smuggle their text or
 * media into every feed.
 */
export async function enrichPostsWithQuotes(
  posts: PostRow[],
  db: D1Database,
  currentUserId?: string | null,
): Promise<void> {
  if (posts.length === 0) return;

  const postIds = posts.map((p) => p.id);
  const idPlaceholders = postIds.map(() => '?').join(',');
  const linksResult = await db
    .prepare(`SELECT id, quoted_post_id FROM posts WHERE id IN (${idPlaceholders}) AND quoted_post_id IS NOT NULL`)
    .bind(...postIds)
    .all<{ id: string; quoted_post_id: string }>();

  const links = linksResult.results || [];
  const quotedIds = [...new Set(links.map((r) => r.quoted_post_id))];
  const quotedMap = new Map<string, QuotedPostRow>();

  if (quotedIds.length > 0) {
    const placeholders = quotedIds.map(() => '?').join(',');
    // Reuse the timeline's visibility predicate (public/unlisted to everyone,
    // private to the author and followers, direct to the author and mentioned
    // users). With no viewer it already allows only public/unlisted rows, so
    // quote enrichment fails closed instead of leaking to anonymous feeds.
    const visibility = visibilityFilter(currentUserId);
    const result = await db
      .prepare(
        `SELECT p.id, p.user_id, p.username, u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language,
              p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key,
              p.thumbnail_key, p.parent_id, p.root_id, COALESCE(p.depth, 0) AS depth,
              COALESCE(p.status, 'published') AS status, p.hidden, p.created_at
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
          LEFT JOIN titles t ON t.id = u.equipped_title_id
       WHERE p.id IN (${placeholders}) AND p.actor_id IS NULL ${visibility.sql}`,
      )
      .bind(...quotedIds, ...visibility.params)
      .all<QuotedPostRow>();

    const visible = (result.results || []).filter((quoted) => quoted.status === 'published' && !quoted.hidden);
    for (const quoted of visible) {
      quotedMap.set(quoted.id, quoted);
    }
    // Quote cards render attachments, so the quoted post needs the same
    // enrichment the timeline gives its own posts.
    await enrichPostsWithAttachments(visible, db);
  }

  for (const post of posts) {
    const link = links.find((r) => r.id === post.id);
    post.quoted_post_id = link?.quoted_post_id ?? null;
    post.quoted_post = link ? quotedMap.get(link.quoted_post_id) || null : null;
  }
}

export async function enrichPostsWithReactions(
  posts: PostRow[],
  db: D1Database,
  currentUserId?: string | null,
): Promise<void> {
  if (posts.length === 0) return;

  const postIds = posts.map((p) => p.id);
  const placeholders = postIds.map(() => '?').join(',');

  const summaryResult = await db
    .prepare(
      `SELECT r.post_id, r.emoji, COUNT(*) AS count,
              SUM(CASE WHEN cs.id IS NOT NULL THEN 1 ELSE 0 END) AS owned,
              COUNT(DISTINCT cs.image_key) AS stamp_images,
              MAX(cs.image_key) AS stamp_image_key
       FROM reactions r
       LEFT JOIN custom_stamps cs ON cs.name = r.emoji AND cs.user_id = r.user_id
       WHERE r.post_id IN (${placeholders})
       GROUP BY r.post_id, r.emoji`,
    )
    .bind(...postIds)
    .all<{
      post_id: string;
      emoji: string;
      count: number;
      owned: number;
      stamp_images: number;
      stamp_image_key: string | null;
    }>();

  const mine = new Set<string>();
  if (currentUserId) {
    const mineResult = await db
      .prepare(`SELECT post_id, emoji FROM reactions WHERE user_id = ? AND post_id IN (${placeholders})`)
      .bind(currentUserId, ...postIds)
      .all<{ post_id: string; emoji: string }>();
    for (const r of mineResult.results || []) {
      mine.add(`${r.post_id}:${r.emoji}`);
    }
  }

  // Resolve stamp URLs only when every reaction for the emoji is backed by the
  // same custom stamp image owned by its reacting user. A legacy/foreign
  // reaction (or a name collision between owners) must never resolve globally.
  const grouped = new Map<string, Array<{ emoji: string; count: number; reacted: boolean; stamp_url?: string }>>();
  for (const row of summaryResult.results || []) {
    if (!grouped.has(row.post_id)) grouped.set(row.post_id, []);
    const entry: { emoji: string; count: number; reacted: boolean; stamp_url?: string } = {
      emoji: row.emoji,
      count: row.count,
      reacted: mine.has(`${row.post_id}:${row.emoji}`),
    };
    if (
      /^:.+:$/.test(row.emoji) &&
      row.count > 0 &&
      row.owned === row.count &&
      row.stamp_images === 1 &&
      row.stamp_image_key
    ) {
      entry.stamp_url = `/api/images/${row.stamp_image_key}`;
    }
    grouped.get(row.post_id)!.push(entry);
  }

  for (const post of posts) {
    post.reactions = grouped.get(post.id) || [];
  }
}
