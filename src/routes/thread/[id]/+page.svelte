<script lang="ts">
import { onMount } from 'svelte';
import { page } from '$app/state';
import { cleanGameTitle } from '../../../../shared/game-title.ts';
import { stripPostColors } from '../../../../shared/post-colors.ts';
import { buildGameDescription, buildGameTitle } from '../../../lib/game-seo.ts';
import { navigate } from '../../../lib/navigation.ts';
import { ogImageUrl } from '../../../lib/og-image.ts';
import { asSeoPostRow, renderBlogPostingJsonLd, renderBreadcrumbJsonLd } from '../../../lib/seo-jsonld.ts';
import SsrPostList from '../../../lib/svelte/SsrPostList.svelte';
import { getSessionUser } from '../../../lib/svelte/session.ts';
import ThreadPage from '../../../lib/svelte/ThreadPage.svelte';
import type { PageProps } from './$types';

const SITE_ORIGIN = 'https://flaxia.app';
const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/og-default-v2.png`;

let { data }: PageProps = $props();

const ssrPosts = $derived(data.root ? [data.root, ...data.replies] : []);
const gamePost = $derived(Boolean(data.root?.payload_key || data.root?.swf_key));
const postTitle = $derived(
  data.root ? cleanGameTitle(data.root.game_title) || buildGameTitle(stripPostColors(data.root.text)) : 'Flaxia',
);
const description = $derived.by(() => {
  const root = data.root;
  if (!root) return 'A post on Flaxia';
  const plain = stripPostColors(root.text).replace(/\s+/g, ' ').trim();
  if (!gamePost) return plain.slice(0, 120) || 'A post on Flaxia';
  return buildGameDescription({
    gameDescription: (root as { game_description?: string | null }).game_description,
    title: postTitle,
    typeLabel: root.swf_key ? 'Flash' : 'Game',
    authorName: root.display_name || root.username,
    text: stripPostColors(root.text),
  });
});
const metaTitle = $derived(`Flaxia - ${postTitle}`);
const canonicalUrl = $derived(
  page.params.id ? `${SITE_ORIGIN}/thread/${encodeURIComponent(page.params.id)}` : page.url.href,
);
const ogImage = $derived.by(() => {
  const post = data.root;
  if (!post) return DEFAULT_OG_IMAGE;
  if (post.thumbnail_key) return `${SITE_ORIGIN}/api/thumbnail/${encodeURIComponent(post.id)}`;
  // Only real image media: an avatar blown up to a 1200x630 card looks wrong,
  // so text/audio/video posts share the Flaxia logo card instead.
  const imageKey = post.gif_key && !/^(audio|video)\//.test(post.gif_key) ? post.gif_key : null;
  return imageKey ? ogImageUrl(SITE_ORIGIN, imageKey) : DEFAULT_OG_IMAGE;
});
const jsonLd = $derived.by(() => {
  const root = data.root;
  if (!root) return '';
  const postUrl = canonicalUrl;
  return [
    renderBlogPostingJsonLd(
      asSeoPostRow(root),
      root.display_name || root.username,
      `${SITE_ORIGIN}/users/${encodeURIComponent(root.username)}`,
      postUrl,
      description,
      ogImage,
      postTitle,
    ),
    renderBreadcrumbJsonLd(
      [
        { label: 'Home', url: `${SITE_ORIGIN}/home` },
        { label: 'Thread', url: postUrl },
      ],
      SITE_ORIGIN,
    ),
  ].join('\n');
});
let currentUser = $state<unknown>(null);
onMount(() => {
  currentUser = getSessionUser() ?? null;
});
</script>

<svelte:head>
  <title>{metaTitle}</title>
  {#if jsonLd}{@html jsonLd}{/if}
  <meta name="description" content={description} />
  <meta property="og:type" content="article" />
  <meta property="og:title" content={metaTitle} />
  <meta property="og:description" content={description} />
  <meta property="og:url" content={canonicalUrl} />
  <meta property="og:image" content={ogImage} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={metaTitle} />
  <meta name="twitter:description" content={description} />
  <meta name="twitter:image" content={ogImage} />
  <link rel="canonical" href={canonicalUrl} />
</svelte:head>

{#key page.params.id}
  <ThreadPage
    postId={page.params.id ?? ''}
    sandboxOrigin={import.meta.env.VITE_SANDBOX_ORIGIN || 'https://sandbox.flaxia.app'}
    initialRoot={data.root}
    initialReplies={data.replies}
    deferred={data.deferred}
    currentUser={currentUser as never}
    onBack={() => void navigate('/home')}
  />
  <SsrPostList posts={ssrPosts} label="Thread" />
{/key}
