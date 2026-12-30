// COEP-safe port of OpenUI Intelligent UI's `HtmlView` component.
//
// Exact behavioral port of upstream `src/components/HtmlView/HtmlView.tsx`
// (sandboxed srcdoc page, strict meta CSP, REPORTER auto-height, STAY link
// interception, theme scheme + numeric data postMessage, pending placeholder,
// height clamp, no-referrer) with two Flaxia-specific additions:
//   - the iframe carries Chromium's `credentialless` boolean attribute so it
//     can load under the `/theia` route's COEP `require-corp` policy;
//   - when running cross-origin isolated in a browser whose
//     `HTMLIFrameElement.prototype` lacks `credentialless` support, it renders
//     an escaped-source fallback card instead of an iframe.
// `sandbox="allow-scripts"` is preserved and same-origin access is never
// granted.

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

// The page runs in a sandboxed iframe: scripts only, an opaque origin (no
// same-origin access, so the app, its cookies and storage stay out of reach),
// no forms, popups or navigation of the app. Its CSP allows inline code and a
// few script CDNs, and no network otherwise.
const CDNS = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh';

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
  'font-src https://fonts.gstatic.com data:',
  'img-src data: blob: https:',
  'media-src data: blob:',
  `connect-src ${CDNS}`,
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

// The view's own 1px border, top and bottom, around the page.
const BORDER = 2;

const MIN_HEIGHT = 80;

const MAX_HEIGHT = 2400;

const AUTO_START = 360;

// Reports the content height to the parent, again when asked, so the view fits the page.
const REPORTER = `<script>(function(){var last=0,vh=0,over=null,walked=false,grew=false,seen=innerHeight;function size(){return Math.ceil(document.documentElement.getBoundingClientRect().height)}function fit(){[document.documentElement,document.body].forEach(function(x){if(x){x.style.setProperty("min-height","0","important");x.style.setProperty("height","auto","important")}});if(walked)return;walked=true;var v=innerHeight;[].forEach.call(document.querySelectorAll("body *"),function(x){var c=getComputedStyle(x);if(Math.abs(parseFloat(c.minHeight)-v)<=1||Math.abs(parseFloat(c.height)-v)<=1)x.style.setProperty("box-sizing","border-box","important")})}function send(){if(!innerHeight)return addEventListener("resize",send,{once:true});var h=size(),v=innerHeight,o=h-v,tied=(grew||v!==seen)&&o>1&&over!==null&&v!==vh&&Math.abs(o-over)<=1;grew=false;seen=v;vh=v;over=o;if(tied){fit();h=size();if(h>=last)return}if(Math.abs(h-last)>1){last=h;parent.postMessage({type:"openui-intelligent-html-view-height",height:h},"*")}}addEventListener("message",function(e){if(e.source!==parent)return;if(e.data==="openui-intelligent-html-view-measure"){last=0;send()}else if(e.data&&e.data.type==="openui-intelligent-html-view-scheme")document.querySelector("style").sheet.cssRules[0].style.colorScheme=e.data.scheme});function mark(){grew=size()>last+1;seen=innerHeight}addEventListener("resize",mark);addEventListener("load",function(){send();setTimeout(function(){removeEventListener("resize",mark);addEventListener("resize",mark)})});new ResizeObserver(send).observe(document.documentElement);send()})()</script>`;

// Links and refresh tags would swap the page; in a srcdoc frame even "#" loads the app's URL.
const STAY = `<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href],area[href]"),h=a?a.getAttribute("href").trim():"";if(!a||/^javascript:/i.test(h))return;e.preventDefault();if(h[0]==="#"){var t=document.getElementById(h.slice(1));if(location.hash===h&&t)t.scrollIntoView();else location.hash=h.slice(1)}},true)</script>`;

const REFRESH = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b[^>]*>/gi;

function documentFor(html: string, scheme: 'light' | 'dark'): string {
  // The policy comes first, so it covers everything in the model's markup.
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:${scheme}}html,body{margin:0}body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>${REPORTER}${STAY}${html.replace(REFRESH, '')}`;
}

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
  const [measured, setMeasured] = useState<number | null>(null);
  // A theme change is sent to the running page, so it keeps its state.
  const [page, setPage] = useState(() => ({ html, srcDoc: documentFor(html, scheme) }));
  if (page.html !== html) setPage({ html, srcDoc: documentFor(html, scheme) });
  const srcDoc = page.html === html ? page.srcDoc : documentFor(html, scheme);
  const sendScheme = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ type: 'openui-intelligent-html-view-scheme', scheme }, '*');
  }, [scheme]);
  useEffect(sendScheme, [sendScheme]);
  const sendData = useCallback(() => {
    const inputs = finiteNumericData(data);
    if (inputs) frame.current?.contentWindow?.postMessage(inputs, '*');
  }, [data]);
  useEffect(sendData, [sendData]);

  useEffect(() => {
    if (fixed) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const payload = event.data as { type?: unknown; height?: unknown };
      if (
        payload?.type === 'openui-intelligent-html-view-height' &&
        typeof payload.height === 'number' &&
        Number.isFinite(payload.height)
      ) {
        setMeasured(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, payload.height + BORDER)));
      }
    };
    window.addEventListener('message', onMessage);
    frame.current?.contentWindow?.postMessage('openui-intelligent-html-view-measure', '*');
    return () => window.removeEventListener('message', onMessage);
  }, [fixed]);

  // A page that is still streaming would reload on every chunk; it runs once complete.
  const boxHeight = fixed ?? measured ?? AUTO_START;
  const label = title || 'Interactive view';
  return createElement(
    'div',
    { style: { ...rootStyle, height: boxHeight } },
    pending
      ? createElement('div', { style: waitStyle }, 'Preparing the interactive view…')
      : shouldUseCoepFallback()
        ? fallbackFor(html, label)
        : createElement(
            'iframe',
            withCredentiallessIframe({
              // Chrome can keep the first page when srcdoc changes right after insertion.
              key: srcDoc,
              ref: frame,
              title: label,
              sandbox: 'allow-scripts',
              srcDoc,
              onLoad: () => {
                sendScheme();
                sendData();
              },
              referrerPolicy: 'no-referrer',
              loading: 'lazy',
              style: frameStyle,
            }),
          ),
  );
}
