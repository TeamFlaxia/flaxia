<script lang="ts">
// Always-visible HTML preview for Theia (Markdown raw HTML blocks, fenced
// html/htm code). Model HTML is posted to the trusted sandbox-origin
// `/html-preview` shell, which renders it in a nested `allow-scripts` iframe
// with upstream HtmlView's strict CSP and opaque origin; the shell cannot
// access the parent page, cookies or storage. Oversized/empty content falls
// back to escaped text.
import { translate } from '../../i18n-svelte.ts';
import {
  canPreviewTheiaHtml,
  getTheiaSandboxOrigin,
  THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE,
  THEIA_HTML_PREVIEW_HEIGHT_MESSAGE,
  THEIA_HTML_PREVIEW_MESSAGE,
  THEIA_HTML_PREVIEW_SHELL_PATH,
} from '../../theia/html-preview.ts';

let { html, title }: { html: string; title?: string } = $props();

const sandboxOrigin = getTheiaSandboxOrigin();
const shellUrl = `${sandboxOrigin}${THEIA_HTML_PREVIEW_SHELL_PATH}`;
const previewable = $derived(canPreviewTheiaHtml(html));

let frame = $state<HTMLIFrameElement | null>(null);
let loadedCount = $state(0);
let failed = $state(false);
let measured = $state<number | null>(null);

function previewScheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  const root = document.documentElement;
  if (root.dataset.theme === 'dark' || root.classList.contains('dark')) return 'dark';
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

$effect(() => {
  const source = html;
  if (!loadedCount || !canPreviewTheiaHtml(source) || !frame) return;
  frame.contentWindow?.postMessage(
    { type: THEIA_HTML_PREVIEW_MESSAGE, html: source, scheme: previewScheme(), data: null },
    sandboxOrigin,
  );
});

$effect(() => {
  if (typeof window === 'undefined') return;
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame?.contentWindow || event.origin !== sandboxOrigin) return;
    const payload = event.data as { type?: unknown; height?: unknown };
    if (
      payload?.type === THEIA_HTML_PREVIEW_HEIGHT_MESSAGE &&
      typeof payload.height === 'number' &&
      Number.isFinite(payload.height)
    ) {
      measured = Math.min(480, Math.max(160, payload.height));
    }
  };
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
});
</script>

{#if previewable && !failed}
  <div class="theia-html-preview">
    <iframe
      bind:this={frame}
      class="theia-html-preview-frame"
      src={shellUrl}
      {...THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE}
      referrerpolicy="no-referrer"
      allow="fullscreen"
      title={title?.trim() || $translate('theia.html_preview')}
      style={measured ? `height: ${measured}px` : undefined}
      onload={() => {
        failed = false;
        loadedCount += 1;
      }}
      onerror={() => {
        failed = true;
      }}
    ></iframe>
  </div>
{:else if html.trim()}
  <pre class="theia-html-fallback">{html}</pre>
{/if}

<style>
  .theia-html-preview {
    width: 100%;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
  }
  .theia-html-preview-frame {
    display: block;
    width: 100%;
    min-height: 160px;
    height: min(360px, 42vh);
    border: 0;
    background: var(--bg-primary);
  }
  .theia-html-fallback {
    margin: 0;
    max-width: 100%;
    max-height: 280px;
    overflow: auto;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 10px;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
