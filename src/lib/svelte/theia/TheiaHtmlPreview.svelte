<script lang="ts">
// Always-visible sandboxed HTML preview for Theia (Markdown raw HTML blocks,
// fenced html/htm code and OpenUI HtmlView). The document is loaded from a
// Blob URL in an iframe with an opaque origin; it cannot access the parent
// page, cookies or storage. Oversized/empty content falls back to escaped text.
import { translate } from '../../i18n-svelte.ts';
import {
  canPreviewTheiaHtml,
  THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE,
  THEIA_HTML_PREVIEW_SANDBOX,
} from '../../theia/html-preview.ts';

let { html, title }: { html: string; title?: string } = $props();

let blobUrl = $state<string | null>(null);

const previewable = $derived(canPreviewTheiaHtml(html));

$effect(() => {
  const source = html;
  if (!canPreviewTheiaHtml(source)) {
    blobUrl = null;
    return;
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') {
    blobUrl = null;
    return;
  }
  const url = URL.createObjectURL(new Blob([source], { type: 'text/html;charset=utf-8' }));
  blobUrl = url;
  return () => {
    URL.revokeObjectURL(url);
  };
});
</script>

{#if previewable}
  <div class="theia-html-preview">
    <iframe
      class="theia-html-preview-frame"
      src={blobUrl ?? undefined}
      sandbox={THEIA_HTML_PREVIEW_SANDBOX}
      {...THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE}
      referrerpolicy="no-referrer"
      allow="fullscreen"
      title={title?.trim() || $translate('theia.html_preview')}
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
