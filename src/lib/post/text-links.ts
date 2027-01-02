/**
 * DOM linkifiers for rendered post text.
 *
 * These helpers only decorate text nodes in an already-sanitized container;
 * they never parse Markdown. Keeping them separate from the Markdown/KaTeX
 * pipeline lets the Svelte text surface stay small and lets profile bios reuse
 * the exact same rules.
 */

// Cache for custom emoji stamps: name -> owner user_id -> image URL. Several
// users may own the same stamp name; keeping every owner lets the lookup pick
// the author's own image instead of whichever row was fetched last.
interface StampCacheEntry {
  name: string;
  url: string;
  user_id: string;
}

type StampCache = Map<string, Map<string, string>>;

let stampCachePromise: Promise<StampCache> | null = null;

async function getStampCache(): Promise<StampCache> {
  if (!stampCachePromise) {
    stampCachePromise = fetch('/api/stamps/all', { credentials: 'include' })
      .then((r) => r.json() as Promise<{ stamps: StampCacheEntry[] }>)
      .then((data) => {
        const map: StampCache = new Map();
        for (const s of data.stamps) {
          let byOwner = map.get(s.name);
          if (!byOwner) {
            byOwner = new Map();
            map.set(s.name, byOwner);
          }
          if (!byOwner.has(s.user_id)) byOwner.set(s.user_id, s.url);
        }
        return map;
      })
      .catch(() => new Map() as StampCache);
  }
  return stampCachePromise;
}

/**
 * Linkifiers must not rewrite text inside links or code. Markdown links are
 * already anchors, and code blocks/spans are literal source.
 */
function isExcludedTextParent(parent: Node | null): boolean {
  const element = parent?.nodeType === 1 ? (parent as Element) : parent?.parentElement;
  return Boolean(element?.closest('a, code, pre'));
}

function textNodesUnder(container: HTMLElement): Text[] {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
  const textNodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    textNodes.push(node as Text);
  }
  return textNodes;
}

/** Convert hashtags to clickable spans. */
export function linkifyHashtags(container: HTMLElement): void {
  for (const textNode of textNodesUnder(container)) {
    const text = textNode.textContent || '';
    const hashtagRegex = /#([a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+)/gu;

    if (!hashtagRegex.test(text)) continue;

    hashtagRegex.lastIndex = 0;

    const parent = textNode.parentNode;
    if (!parent || isExcludedTextParent(parent)) continue;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = hashtagRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }

      const hashtag = match[1];
      const span = document.createElement('span');
      span.className = 'hashtag-link';
      span.textContent = `#${hashtag}`;
      span.style.cursor = 'pointer';
      // Route through the shared helper so SvelteKit keeps ownership of
      // history.state. Loaded lazily because navigation.ts imports the
      // SvelteKit-only `$app/navigation` virtual module, while these DOM
      // linkifiers are also imported by plain Node unit tests.
      span.addEventListener('click', () => {
        void import('../navigation.ts').then(({ navigate }) => navigate(`/explore?tag=${encodeURIComponent(hashtag)}`));
      });
      fragment.appendChild(span);

      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    parent.replaceChild(fragment, textNode);
  }
}

/** Convert URLs to real anchors. */
export function linkifyUrls(container: HTMLElement): void {
  for (const textNode of textNodesUnder(container)) {
    const text = textNode.textContent || '';

    // Regex to match URLs starting with https:// or www.
    const urlRegex = /(?:https?:\/\/|www\.)[^\s<>()]+/g;

    if (!urlRegex.test(text)) continue;

    urlRegex.lastIndex = 0;

    const parent = textNode.parentNode;
    if (!parent || isExcludedTextParent(parent)) continue;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = urlRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }

      let url = match[0];
      const displayUrl = url;

      // Add https:// if URL starts with www.
      if (url.startsWith('www.')) {
        url = 'https://' + url;
      }

      const link = document.createElement('a');
      link.href = url;
      link.className = 'url-link';
      link.textContent = displayUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      fragment.appendChild(link);

      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    parent.replaceChild(fragment, textNode);
  }
}

/** Build a map from username → user_id from the mentions JSON string. */
export function parseMentions(mentions?: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!mentions) return map;
  try {
    const data = JSON.parse(mentions) as Array<{ username: string; user_id?: string }>;
    for (const m of data) {
      if (typeof m?.user_id === 'string') map.set(m.username.toLowerCase(), m.user_id);
    }
  } catch {}
  return map;
}

/**
 * Local mentions only. A cross-instance `@user@domain` handle is never
 * linkified to a remote profile; the trailing `@` keeps it out of the match.
 */
const MENTION_REGEX = /(?<![a-zA-Z0-9_.@-])@([a-zA-Z0-9_]{1,30})(?![a-zA-Z0-9_@])/g;

/** Convert local @username mentions to clickable spans. */
export function linkifyMentions(container: HTMLElement, mentions?: string): void {
  const mentionMap = parseMentions(mentions);

  for (const textNode of textNodesUnder(container)) {
    const text = textNode.textContent || '';
    const mentionRegex = new RegExp(MENTION_REGEX.source, MENTION_REGEX.flags);

    if (!mentionRegex.test(text)) continue;

    mentionRegex.lastIndex = 0;

    const parent = textNode.parentNode;
    if (!parent || isExcludedTextParent(parent)) continue;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = mentionRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }

      const username = match[1];
      const userExists = mentionMap.has(username.toLowerCase());
      if (userExists) {
        const span = document.createElement('span');
        span.className = 'mention-link';
        span.textContent = `@${username}`;
        span.style.cursor = 'pointer';
        span.dataset.mentionTarget = `/profile/${encodeURIComponent(username)}`;
        // Same lazy import as the hashtag handler: no pushState, no custom
        // bridge event, and no stopPropagation (PostCard's fallback still runs).
        span.addEventListener('click', () => {
          void import('../navigation.ts').then(({ navigate }) => navigate(`/profile/${encodeURIComponent(username)}`));
        });
        fragment.appendChild(span);
      } else {
        fragment.appendChild(document.createTextNode(`@${username}`));
      }

      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    parent.replaceChild(fragment, textNode);
  }
}

/** Convert custom `:stamp:` emoji to images owned by the post author. */
export async function linkifyCustomEmoji(
  container: HTMLElement,
  authorId?: string,
  shouldApply: () => boolean = () => true,
): Promise<void> {
  const stampCache = await getStampCache();
  if (stampCache.size === 0 || !shouldApply()) return;

  // Match :name: format
  const emojiRegex = /:([a-zA-Z0-9_-]+):/g;

  for (const textNode of textNodesUnder(container)) {
    const text = textNode.textContent || '';
    if (!emojiRegex.test(text)) continue;

    emojiRegex.lastIndex = 0;

    const parent = textNode.parentNode;
    if (!parent || isExcludedTextParent(parent)) continue;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = emojiRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }

      const stampName = match[0];
      const owners = stampCache.get(stampName);
      let stampUrl: string | undefined;
      if (owners) {
        stampUrl = authorId === undefined ? owners.values().next().value : owners.get(authorId);
      }

      // For posts/chat: only render if stamp owner matches authorId.
      // For reactions (authorId is undefined): render any owner's image.
      if (stampUrl) {
        const img = document.createElement('img');
        img.src = stampUrl;
        img.alt = stampName;
        img.className = 'custom-emoji';
        img.title = stampName;
        fragment.appendChild(img);
      } else {
        fragment.appendChild(document.createTextNode(match[0]));
      }

      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    parent.replaceChild(fragment, textNode);
  }
}
