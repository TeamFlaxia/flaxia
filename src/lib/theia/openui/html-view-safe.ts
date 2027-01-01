// COEP-safe port of OpenUI Intelligent UI's `HtmlView` component.
//
// Behavioral port of upstream `src/components/HtmlView/HtmlView.tsx`
// (strict meta CSP, REPORTER auto-height, STAY link interception, theme scheme
// + numeric data postMessage, pending placeholder, height clamp, no-referrer)
// through Flaxia's trusted sandbox-origin `/html-preview` shell. The parent
// iframe loads `/html-preview` (like `/zip-preview`) instead of rendering
// `srcdoc` under the `/theia` hash CSP; the shell wraps model HTML in a nested
// `sandbox="allow-scripts"` srcdoc iframe with upstream's strict CSP, so
// inline model scripts/games/canvas run while the parent origin stays out of
// reach and same-origin access is never granted.
//
// Flaxia-specific additions:
//   - the outer iframe carries Chromium's `credentialless` boolean attribute
//     so the sandbox shell can load under the `/theia` route's COEP
//     `require-corp` policy;
//   - when running cross-origin isolated in a browser whose
//     `HTMLIFrameElement.prototype` lacks `credentialless` support, it renders
//     an escaped-source fallback card instead of an iframe.

import { useTheme } from '@openuidev/react-components';
import {
  type ClassAttributes,
  type CSSProperties,
  createElement,
  type IframeHTMLAttributes,
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  getTheiaSandboxOrigin,
  THEIA_HTML_PREVIEW_HEIGHT_MESSAGE,
  THEIA_HTML_PREVIEW_MEASURE_MESSAGE,
  THEIA_HTML_PREVIEW_MESSAGE,
  THEIA_HTML_PREVIEW_SHELL_PATH,
} from '../html-preview.ts';

export interface SafeHtmlViewProps {
  /** A whole page: markup, inline styles and inline scripts. */
  html: string;
  /** In px; without one, the view fits its content. */
  height?: number;
  title?: string;
  /** Only explicit finite numeric inputs are forwarded to the embedded page. */
  data?: unknown;
  /** Shows a placeholder instead, e.g. while the page is still streaming. */
  pending?: boolean;
}

export interface CoepIframeEnvironment {
  crossOriginIsolated: boolean;
  credentiallessSupported: boolean;
}

/** True when cross-origin isolation needs the `credentialless` fallback. */
export function coepNeedsFallback(env: CoepIframeEnvironment): boolean {
  return env.crossOriginIsolated && !env.credentiallessSupported;
}

/** True in a browser that cannot load cross-origin iframes under COEP. */
export function shouldUseCoepFallback(): boolean {
  const crossOriginIsolated = typeof window !== 'undefined' && window.crossOriginIsolated === true;
  const credentiallessSupported =
    typeof HTMLIFrameElement !== 'undefined' && 'credentialless' in HTMLIFrameElement.prototype;
  return coepNeedsFallback({ crossOriginIsolated, credentiallessSupported });
}

export type CredentiallessIframeProps = IframeHTMLAttributes<HTMLIFrameElement> &
  ClassAttributes<HTMLIFrameElement> & { credentialless?: string };

/**
 * Adds the HTML `credentialless` empty boolean attribute to iframe props.
 * React's type definitions do not declare it yet; an intersection type keeps
 * the attribute explicit without an `any` escape hatch.
 */
export function withCredentiallessIframe(
  props: Omit<CredentiallessIframeProps, 'credentialless'>,
): CredentiallessIframeProps {
  return { ...props, credentialless: 'true' };
}

// The view's own 1px border, top and bottom, around the page.
const BORDER = 2;

const MIN_HEIGHT = 80;

const MAX_HEIGHT = 2400;

const AUTO_START = 360;

const rootStyle: CSSProperties = {
  boxSizing: 'border-box',
  position: 'relative',
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--bg-primary)',
};

const frameStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  height: '100%',
  border: 0,
  background: 'transparent',
};

const waitStyle: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  height: '100%',
  color: 'var(--text-secondary)',
  fontSize: 13,
};

const fallbackStyle: CSSProperties = {
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  height: '100%',
  padding: '12px 14px',
  overflow: 'auto',
  color: 'var(--text-primary)',
  fontSize: 13,
};

const fallbackNoteStyle: CSSProperties = {
  margin: 0,
  color: 'var(--text-secondary)',
};

const fallbackSourceStyle: CSSProperties = {
  margin: 0,
  flex: '1 1 auto',
  minHeight: 0,
  overflow: 'auto',
  padding: '8px 10px',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-elevated)',
  fontFamily: 'var(--font-mono)',
  fontSize: '0.75rem',
  lineHeight: 1.45,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};

function fallbackFor(html: string, title: string): ReactElement {
  return createElement(
    'div',
    { role: 'region', 'aria-label': `${title} (HTML source)`, style: fallbackStyle },
    createElement(
      'p',
      { style: fallbackNoteStyle },
      'Interactive HTML preview is unavailable in this browser under cross-origin isolation. Source shown instead.',
    ),
    createElement('pre', { style: fallbackSourceStyle }, html),
  );
}

function finiteNumericData(data: unknown): Record<string, number> | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const entries = Object.entries(data as Record<string, unknown>).filter(
    (entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]),
  );
  // The scripts-only sandbox has an opaque origin. Send only explicit finite numbers.
  return entries.length ? Object.fromEntries(entries) : null;
}

/** A sandboxed HTML page with inline JS, for games and canvas. */
export function SafeHtmlView({ html, height, title, pending, data }: SafeHtmlViewProps): ReactElement {
  const frame = useRef<HTMLIFrameElement>(null);
  const { mode } = useTheme();
  const scheme: 'light' | 'dark' = mode === 'dark' ? 'dark' : 'light';
  const fixed = typeof height === 'number' && height > 0 ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)) : null;
  const sandboxOrigin = getTheiaSandboxOrigin();
  const shellUrl = `${sandboxOrigin}${THEIA_HTML_PREVIEW_SHELL_PATH}`;
  const [measured, setMeasured] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState(false);

  const postPreview = useCallback(() => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    target.postMessage(
      { type: THEIA_HTML_PREVIEW_MESSAGE, html, scheme, data: finiteNumericData(data) },
      sandboxOrigin,
    );
  }, [html, scheme, data, sandboxOrigin]);

  // Send the initial page once the shell document is ready, then update the
  // nested frame in place when html/scheme/data change (no shell reload).
  useEffect(() => {
    if (pending || loaded === 0) return;
    postPreview();
  }, [loaded, pending, postPreview]);

  useEffect(() => {
    if (fixed || pending || loaded === 0) return;
    frame.current?.contentWindow?.postMessage(THEIA_HTML_PREVIEW_MEASURE_MESSAGE, sandboxOrigin);
  }, [fixed, pending, loaded, sandboxOrigin]);

  useEffect(() => {
    if (fixed) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== sandboxOrigin) return;
      const payload = event.data as { type?: unknown; height?: unknown };
      if (
        payload?.type === THEIA_HTML_PREVIEW_HEIGHT_MESSAGE &&
        typeof payload.height === 'number' &&
        Number.isFinite(payload.height)
      ) {
        setMeasured(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, payload.height + BORDER)));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [fixed, sandboxOrigin]);

  // A page that is still streaming would reload on every chunk; it runs once complete.
  const boxHeight = fixed ?? measured ?? AUTO_START;
  const label = title || 'Interactive view';
  return createElement(
    'div',
    { style: { ...rootStyle, height: boxHeight } },
    pending
      ? createElement('div', { style: waitStyle }, 'Preparing the interactive view…')
      : shouldUseCoepFallback() || failed
        ? fallbackFor(html, label)
        : createElement(
            'iframe',
            withCredentiallessIframe({
              ref: frame,
              title: label,
              src: shellUrl,
              allow: 'fullscreen',
              onLoad: () => {
                setFailed(false);
                setLoaded((count) => count + 1);
              },
              onError: () => setFailed(true),
              referrerPolicy: 'no-referrer',
              loading: 'lazy',
              style: frameStyle,
            }),
          ),
  );
}
