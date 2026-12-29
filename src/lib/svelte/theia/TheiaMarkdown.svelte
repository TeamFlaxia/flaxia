<script lang="ts">
// Safe Markdown renderer for Theia assistant messages: renders the AST from
// parseTheiaMarkdown through recursive Svelte snippets, so every text node is
// escaped by Svelte interpolation only.
import {
  parseTheiaMarkdown,
  type TheiaMarkdownBlock,
  type TheiaMarkdownInline,
  type TheiaMarkdownListItem,
} from '../../theia/markdown.ts';
import TheiaHtmlPreview from './TheiaHtmlPreview.svelte';

let { text }: { text: string } = $props();

const blocks = $derived(parseTheiaMarkdown(text));

function isHtmlLanguage(language: string): boolean {
  const normalized = language.toLowerCase();
  return normalized === 'html' || normalized === 'htm';
}
</script>

{#snippet renderInline(nodes: TheiaMarkdownInline[])}
  {#each nodes as node, index (index)}
    {#if node.type === 'text'}
      {node.text}
    {:else if node.type === 'code'}
      <code class="theia-md__code">{node.text}</code>
    {:else if node.type === 'break'}
      <br />
    {:else if node.type === 'strong'}
      <strong class="theia-md__strong">{@render renderInline(node.children)}</strong>
    {:else if node.type === 'em'}
      <em class="theia-md__em">{@render renderInline(node.children)}</em>
    {:else if node.type === 'strike'}
      <s class="theia-md__strike">{@render renderInline(node.children)}</s>
    {:else if node.type === 'link'}
      <a
        class="theia-md__link"
        href={node.href}
        target="_blank"
        rel="noopener noreferrer"
      >{@render renderInline(node.children)}</a>
    {/if}
  {/each}
{/snippet}

{#snippet renderItems(items: TheiaMarkdownListItem[])}
  {#each items as item, index (index)}
    <li class="theia-md__li">{@render renderBlocks(item.children)}</li>
  {/each}
{/snippet}

{#snippet renderBlocks(list: TheiaMarkdownBlock[])}
  {#each list as block, index (index)}
    {#if block.type === 'paragraph'}
      <p class="theia-md__p">{@render renderInline(block.children)}</p>
    {:else if block.type === 'heading'}
      <svelte:element
        this={`h${block.level}`}
        class="theia-md__h"
        data-level={block.level}
      >{@render renderInline(block.children)}</svelte:element>
    {:else if block.type === 'html'}
      <div class="theia-md__html">
        <TheiaHtmlPreview html={block.text} />
      </div>
    {:else if block.type === 'code_block'}
      {#if isHtmlLanguage(block.language)}
        <div class="theia-md__html">
          <TheiaHtmlPreview html={block.text} />
        </div>
      {:else}
        <pre class="theia-md__pre" data-language={block.language || undefined}><code
            class="theia-md__pre-code"
          >{block.text}</code></pre>
      {/if}
    {:else if block.type === 'blockquote'}
      <blockquote class="theia-md__quote">{@render renderBlocks(block.children)}</blockquote>
    {:else if block.type === 'list'}
      {#if block.ordered}
        <ol class="theia-md__list" start={block.start !== 1 ? block.start : undefined}>
          {@render renderItems(block.items)}
        </ol>
      {:else}
        <ul class="theia-md__list">
          {@render renderItems(block.items)}
        </ul>
      {/if}
    {:else if block.type === 'hr'}
      <hr class="theia-md__hr" />
    {:else if block.type === 'table'}
      <div class="theia-md__table-wrap">
        <table class="theia-md__table">
          {#if block.header.length > 0}
            <thead>
              <tr>
                {#each block.header as cell, cellIndex (cellIndex)}
                  <th scope="col">{@render renderInline(cell)}</th>
                {/each}
              </tr>
            </thead>
          {/if}
          {#if block.rows.length > 0}
            <tbody>
              {#each block.rows as row, rowIndex (rowIndex)}
                <tr>
                  {#each row as cell, cellIndex (cellIndex)}
                    <td>{@render renderInline(cell)}</td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          {/if}
        </table>
      </div>
    {/if}
  {/each}
{/snippet}

{#if blocks.length > 0}
  <div class="theia-md">
    {@render renderBlocks(blocks)}
  </div>
{/if}

<style>
  .theia-md {
    min-width: 0;
    max-width: 100%;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .theia-md > :first-child {
    margin-top: 0;
  }
  .theia-md > :last-child {
    margin-bottom: 0;
  }
  .theia-md__p {
    margin: 0 0 0.6em;
  }
  .theia-md__h {
    margin: 0.8em 0 0.4em;
    color: var(--text-primary);
    font-family: var(--font-display);
    font-weight: 700;
    line-height: 1.3;
  }
  .theia-md__h[data-level='1'] {
    font-size: 1.2rem;
  }
  .theia-md__h[data-level='2'] {
    font-size: 1.08rem;
  }
  .theia-md__h[data-level='3'] {
    font-size: 0.98rem;
  }
  .theia-md__h[data-level='4'],
  .theia-md__h[data-level='5'],
  .theia-md__h[data-level='6'] {
    font-size: 0.92rem;
  }
  .theia-md__strong {
    font-weight: 700;
  }
  .theia-md__em {
    font-style: italic;
  }
  .theia-md__strike {
    text-decoration: line-through;
  }
  .theia-md__code {
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 0.1em 0.35em;
    font-family: var(--font-mono);
    font-size: 0.86em;
    overflow-wrap: anywhere;
  }
  .theia-md__html {
    margin: 0 0 0.6em;
    min-width: 0;
    max-width: 100%;
  }
  .theia-md__pre {
    margin: 0 0 0.6em;
    max-width: 100%;
    overflow-x: auto;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-tertiary);
    padding: 8px 10px;
    font-family: var(--font-mono);
    font-size: 0.82rem;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .theia-md__pre-code {
    font: inherit;
  }
  .theia-md__link {
    color: var(--accent-text);
    font-weight: 600;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .theia-md__link:hover {
    text-decoration: underline;
  }
  .theia-md__link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
  .theia-md__quote {
    margin: 0 0 0.6em;
    border-left: 2px solid var(--border);
    padding: 0 0 0 10px;
    color: var(--text-secondary);
  }
  .theia-md__quote > :first-child {
    margin-top: 0;
  }
  .theia-md__quote > :last-child {
    margin-bottom: 0;
  }
  .theia-md__list {
    margin: 0 0 0.6em;
    padding-left: 1.35em;
  }
  .theia-md__li {
    margin: 0.15em 0;
  }
  .theia-md__li > .theia-md__list {
    margin: 0.2em 0 0;
  }
  .theia-md__hr {
    margin: 0.8em 0;
    border: 0;
    border-top: 1px solid var(--border);
  }
  .theia-md__table-wrap {
    max-width: 100%;
    margin: 0 0 0.6em;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
  }
  .theia-md__table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.82rem;
  }
  .theia-md__table th,
  .theia-md__table td {
    padding: 5px 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  .theia-md__table th {
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-weight: 600;
  }
  .theia-md__table tbody tr:last-child td {
    border-bottom: 0;
  }
</style>
