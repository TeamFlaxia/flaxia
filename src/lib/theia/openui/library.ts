// Flaxia Theia OpenUI library (docs/theia.md §Generative UI).
//
// exact port of OpenUI Intelligent UI 0.0.8 (52 components, 59 functions,
// root `Col`, upstream componentGroups/schemas/promptOptions), extended
// immutably with:
//   - Theia's `CopyToClipboard` custom action (used by the demo / cards);
//   - a security-hardened `YouTube` component: same upstream schema and
//     description, but sandbox="allow-scripts allow-popups" (Flaxia keeps
//     every iframe on an opaque origin; upstream ships a same-origin sandbox).
// Upstream's HtmlView already uses sandbox="allow-scripts" plus a strict CSP.
import { library as upstreamLibrary } from '@openuidev/intelligent-ui-library';
import type { LibraryJSONSchema, PromptSpec } from '@openuidev/lang-core';
import { defineAction } from '@openuidev/react-lang';
import { createElement, type ReactElement } from 'react';
import { z } from 'zod/v4';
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

function renderSafeYouTube({ video, title }: { video: unknown; title: unknown }): ReactElement | null {
  const input = typeof video === 'string' ? video.trim() : '';
  if (!input) return null;
  const id = youtubeIdOf(input);
  if (!id) return null;
  const label = typeof title === 'string' && title.trim() ? title.trim() : 'YouTube video';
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
    createElement('iframe', {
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
  );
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
  return withAction.extend({ components: { override: [safeYouTube] } });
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
