<script lang="ts">
// Renders the expanded body of one Theia thinking row: shell transcripts,
// read/search/image results or plain text. All content is interpolated as text
// by Svelte; image sources and links are validated by buildTheiaThinkDetail.
import { translate } from '../../i18n-svelte.ts';
import type { TheiaThinkDetail } from '../../theia/thinking-detail.ts';
import TheiaMarkdown from './TheiaMarkdown.svelte';

let { detail }: { detail: TheiaThinkDetail } = $props();
</script>

{#if detail.kind === 'shell'}
  <div class="theia-think-detail theia-think-detail--shell">
    {#if detail.command}
      <div class="theia-think-detail__command">
        <span class="theia-think-detail__prompt" aria-hidden="true">$</span>
        <span>{detail.command}</span>
      </div>
    {/if}
    {#if detail.stdout}
      <pre class="theia-think-detail__output">{detail.stdout}</pre>
    {/if}
    {#if detail.stderr}
      <pre class="theia-think-detail__output theia-think-detail__output--error">{detail.stderr}</pre>
    {/if}
    {#if detail.exitCode !== null || detail.timedOut}
      <div class="theia-think-detail__meta">
        {#if detail.timedOut}
          <span class="theia-think-detail__badge" data-tone="danger">timed out</span>
        {/if}
        {#if detail.exitCode !== null}
          <span class="theia-think-detail__badge" data-tone={detail.exitCode === 0 ? 'ok' : 'danger'}>
            exit {detail.exitCode}
          </span>
        {/if}
      </div>
    {/if}
  </div>
{:else if detail.kind === 'code'}
  <pre class="theia-think-detail__pre" data-language={detail.language ?? undefined}><code>{detail.text}</code></pre>
{:else if detail.kind === 'search'}
  {#if detail.results.length > 0}
    <ol class="theia-think-detail__results">
      {#each detail.results as result, index (index)}
        <li class="theia-think-detail__result">
          {#if result.url}
            <a
              class="theia-think-detail__link"
              href={result.url}
              target="_blank"
              rel="noopener noreferrer">{result.title}</a>
          {:else}
            <span class="theia-think-detail__title">{result.title}</span>
          {/if}
          {#if result.snippet}
            <p class="theia-think-detail__snippet">{result.snippet}</p>
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    <p class="theia-think-detail__empty">{$translate('theia.think_no_results')}</p>
  {/if}
{:else if detail.kind === 'image'}
  {#if detail.images.length > 0}
    <div class="theia-think-detail__images">
      {#each detail.images as image, index (index)}
        <img
          class="theia-think-detail__image"
          src={image.src}
          alt={image.alt}
          loading="lazy"
          referrerpolicy="no-referrer"
        />
      {/each}
    </div>
  {/if}
  {#if detail.text}
    <pre class="theia-think-detail__pre">{detail.text}</pre>
  {/if}
{:else if detail.markdown}
  <div class="theia-think-detail theia-think-detail--markdown">
    <TheiaMarkdown text={detail.text} />
  </div>
{:else}
  <pre class="theia-think-detail__pre">{detail.text}</pre>
{/if}

<style>
  .theia-think-detail__pre,
  .theia-think-detail__output,
  .theia-think-detail__command {
    font-family: var(--font-mono);
    font-size: 0.78rem;
    line-height: 1.45;
  }
  .theia-think-detail {
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-tertiary);
    padding: 8px 10px;
  }
  .theia-think-detail--shell {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .theia-think-detail__command {
    display: flex;
    gap: 6px;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .theia-think-detail__prompt {
    color: var(--text-muted);
  }
  .theia-think-detail__output {
    margin: 0;
    max-height: 220px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-secondary);
  }
  .theia-think-detail__output--error {
    color: var(--danger-text);
  }
  .theia-think-detail__meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-think-detail__badge {
    border-radius: var(--radius-pill);
    padding: 1px 7px;
    font-size: 0.7rem;
    font-weight: 600;
    background: var(--bg-secondary);
    color: var(--text-secondary);
  }
  .theia-think-detail__badge[data-tone='danger'] {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-think-detail__badge[data-tone='ok'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-think-detail__pre {
    margin: 0;
    max-height: 220px;
    overflow: auto;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-tertiary);
    padding: 8px 10px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .theia-think-detail__pre code {
    font: inherit;
  }
  .theia-think-detail__results {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0 0 0 18px;
    font-family: var(--font-sans);
    font-size: 0.82rem;
  }
  .theia-think-detail__result {
    min-width: 0;
  }
  .theia-think-detail__link {
    color: var(--accent-text);
    font-weight: 600;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .theia-think-detail__link:hover {
    text-decoration: underline;
  }
  .theia-think-detail__link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
  .theia-think-detail__title {
    color: var(--text-primary);
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .theia-think-detail__snippet {
    margin: 2px 0 0;
    color: var(--text-secondary);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-think-detail__empty {
    margin: 0;
    color: var(--text-muted);
    font-family: var(--font-sans);
    font-size: 0.8rem;
  }
  .theia-think-detail__images {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 6px;
  }
  .theia-think-detail__images:last-child {
    margin-bottom: 0;
  }
  .theia-think-detail__image {
    display: block;
    max-width: 100%;
    height: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .theia-think-detail--markdown {
    font-family: var(--font-sans);
    font-size: inherit;
    line-height: inherit;
  }
</style>
