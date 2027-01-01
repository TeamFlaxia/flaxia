// Flaxia Theia OpenUI library (docs/theia.md §Generative UI).
//
// exact port of OpenUI Intelligent UI 0.0.8 (52 components, 59 functions,
// root `Col`, upstream componentGroups/schemas/promptOptions), extended
// immutably with:
//   - Theia's `CopyToClipboard` custom action (used by the demo / cards);
//   - a security-hardened `YouTube` component: same upstream schema and
//     description, but sandbox="allow-scripts allow-popups" (Flaxia keeps
//     every iframe on an opaque origin; upstream ships a same-origin sandbox).
//     The iframe carries Chromium's `credentialless` attribute for the
//     `/theia` COEP require-corp policy, and cross-origin-isolated browsers
//     without credentialless support get a safe watch-link fallback card.
//   - a COEP-safe `HtmlView` component (`html-view-safe.ts`) that preserves
//     upstream's sandbox="allow-scripts" + strict meta CSP, marks its iframe
//     `credentialless`, and falls back to escaped source when unsupported.
import { library as upstreamLibrary } from '@openuidev/intelligent-ui-library';
import type { LibraryJSONSchema, PromptSpec } from '@openuidev/lang-core';
import { defineAction, useIsStreaming } from '@openuidev/react-lang';
import { createElement, type ReactElement } from 'react';
import { z } from 'zod/v4';
import { SafeHtmlView, shouldUseCoepFallback, withCredentiallessIframe } from './html-view-safe.ts';
import {
  THEIA_OPENUI_ACTIONS,
  THEIA_OPENUI_COMPONENTS,
  THEIA_OPENUI_FUNCTIONS,
  THEIA_OPENUI_ROOT,
} from './manifest.ts';

export {
  THEIA_OPENUI_ACTIONS,
  THEIA_OPENUI_COMPONENTS,
  THEIA_OPENUI_FUNCTIONS,
  THEIA_OPENUI_LIBRARY_ID,
  THEIA_OPENUI_PROMPT_MAX_CHARS,
  THEIA_OPENUI_ROOT,
} from './manifest.ts';

const CopyToClipboard = defineAction({
  name: 'CopyToClipboard',
  description: 'Copy text to the clipboard',
  params: z.object({
    text: z.string().describe('Text to copy'),
  }),
});

const YOUTUBE_HOST = /^(?:https?:)?(?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)(?=[/?#]|$)/i;
const YOUTUBE_PATH = /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/|\/v\/)([\w-]{11})(?![\w-])/;
const YOUTUBE_BARE = /^([\w-]{11})(?:[?&#]|$)/;
const YOUTUBE_START = /[?&#](?:t|start)=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?(?:[&#]|$)/;

function youtubeIdOf(video: string): string | undefined {
  return YOUTUBE_BARE.exec(video)?.[1] ?? (YOUTUBE_HOST.test(video) ? YOUTUBE_PATH.exec(video)?.[1] : undefined);
}

function youtubeStartOf(video: string): string {
  const match = YOUTUBE_START.exec(video);
  const seconds = match ? Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0;
  return seconds > 0 ? `?start=${seconds}` : '';
}

function youtubeWatchUrl(id: string, input: string): string {
  const start = youtubeStartOf(input);
  return `https://www.youtube.com/watch?v=${id}${start ? `&${start.slice(1)}` : ''}`;
}

function renderYouTubeFallbackCard(id: string, input: string, label: string): ReactElement {
  return createElement(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        minWidth: 0,
        maxWidth: '100%',
        aspectRatio: '16 / 9',
        padding: 12,
        boxSizing: 'border-box',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        background: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
      },
    },
    createElement(
      'a',
      {
        href: youtubeWatchUrl(id, input),
        target: '_blank',
        rel: 'noopener noreferrer',
        style: { color: 'var(--link)', fontWeight: 600 },
      },
      label,
    ),
    createElement('span', { style: { color: 'var(--text-secondary)', fontSize: 12 } }, 'Watch on YouTube'),
  );
}

function renderSafeYouTube({ video, title }: { video: unknown; title: unknown }): ReactElement | null {
  const input = typeof video === 'string' ? video.trim() : '';
  if (!input) return null;
  const id = youtubeIdOf(input);
  if (!id) return null;
  const label = typeof title === 'string' && title.trim() ? title.trim() : 'YouTube video';
  if (shouldUseCoepFallback()) return renderYouTubeFallbackCard(id, input, label);
  return createElement(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        minWidth: 0,
        maxWidth: '100%',
      },
    },
    createElement(
      'iframe',
      withCredentiallessIframe({
        src: `https://www.youtube-nocookie.com/embed/${id}${youtubeStartOf(input)}`,
        title: label,
        loading: 'lazy',
        allow: 'accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen',
        allowFullScreen: true,
        referrerPolicy: 'strict-origin-when-cross-origin',
        sandbox: 'allow-scripts allow-popups',
        style: {
          display: 'block',
          width: '100%',
          aspectRatio: '16 / 9',
          border: 0,
        },
      }),
    ),
  );
}

interface HtmlViewBindingArgs {
  props: {
    html?: unknown;
    height?: unknown;
    title?: unknown;
    data?: unknown;
  };
}

function TheiaHtmlViewBinding({ props }: HtmlViewBindingArgs): ReactElement {
  const streaming = useIsStreaming();
  return createElement(SafeHtmlView, {
    html: typeof props.html === 'string' ? props.html : '',
    height: typeof props.height === 'number' ? props.height : undefined,
    title: typeof props.title === 'string' ? props.title : undefined,
    pending: streaming,
    data: props.data,
  });
}

let cachedLibrary: ReturnType<typeof createTheiaLibrary> | null = null;

function createTheiaLibrary() {
  const withAction = upstreamLibrary.extend({ actions: { add: [CopyToClipboard] } });
  const upstreamYouTube = withAction.components.YouTube;
  if (!upstreamYouTube) throw new Error('Upstream OpenUI library is missing YouTube');
  const safeYouTube: typeof upstreamYouTube = {
    ...upstreamYouTube,
    component: ({ props }) => renderSafeYouTube({ video: props.video, title: props.title }),
  };
  const upstreamHtmlView = withAction.components.HtmlView;
  if (!upstreamHtmlView) throw new Error('Upstream OpenUI library is missing HtmlView');
  const safeHtmlView: typeof upstreamHtmlView = {
    ...upstreamHtmlView,
    component: TheiaHtmlViewBinding,
  };
  return withAction.extend({ components: { override: [safeYouTube, safeHtmlView] } });
}

export function getTheiaOpenUiLibrary() {
  if (!cachedLibrary) cachedLibrary = createTheiaLibrary();
  return cachedLibrary;
}

let cachedSchema: LibraryJSONSchema | null = null;

export function getTheiaOpenUiLibrarySchema(): LibraryJSONSchema {
  if (!cachedSchema) cachedSchema = getTheiaOpenUiLibrary().toJSONSchema();
  return cachedSchema;
}

export function getTheiaOpenUiLibrarySpec(): PromptSpec {
  return getTheiaOpenUiLibrary().toSpec();
}

// Keep the lightweight plugin manifest and upstream library in lockstep.
function assertManifestParity(): void {
  const library = getTheiaOpenUiLibrary();
  if (library.root !== THEIA_OPENUI_ROOT) {
    throw new Error('Theia OpenUI manifest root is out of sync with library.ts');
  }
  const components = Object.keys(library.components);
  if (components.join(',') !== THEIA_OPENUI_COMPONENTS.join(',')) {
    throw new Error('Theia OpenUI component manifest is out of sync with library.ts');
  }
  const functions = Object.keys(library.functions ?? {});
  if (functions.join(',') !== THEIA_OPENUI_FUNCTIONS.join(',')) {
    throw new Error('Theia OpenUI function manifest is out of sync with library.ts');
  }
  const actions = Object.keys(library.actions ?? {});
  if (actions.join(',') !== THEIA_OPENUI_ACTIONS.join(',')) {
    throw new Error('Theia OpenUI action manifest is out of sync with library.ts');
  }
}
assertManifestParity();
