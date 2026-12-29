<script lang="ts">
// Svelte 5 renderer for Theia's OpenUI Lang subset (docs/theia.md
// §Generative UI). The lang-core runtime is loaded lazily through the runtime
// module inside an effect so standard chat never downloads it. HtmlView maps
// to the always-visible sandboxed TheiaHtmlPreview iframe.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import TheiaHtmlPreview from './TheiaHtmlPreview.svelte';

let {
  source,
  streaming = false,
  onAssistant,
}: {
  source: string;
  streaming?: boolean;
  onAssistant?: (text: string) => void;
} = $props();

interface OpenUiViewError {
  message: string;
  code?: string;
}

interface OpenUiViewLike {
  tree: unknown;
  incomplete: boolean;
  errors: OpenUiViewError[];
  streaming: boolean;
}

interface OpenUiFieldLike {
  name: string | null;
  value: unknown;
  set(value: unknown): void;
}

type OpenUiActionEffect =
  | { type: 'continue_conversation'; message: string; context?: unknown }
  | { type: 'open_url'; url: string }
  | { type: 'copy_to_clipboard'; text: string };

interface OpenUiSessionLike {
  update(source: string, streaming: boolean): OpenUiViewLike;
  getView(): OpenUiViewLike;
  subscribe(listener: () => void): () => void;
  runAction(action: unknown): OpenUiActionEffect[];
  setState(name: string, value: unknown): void;
  dispose(): void;
  readField(propValue: unknown): OpenUiFieldLike | null;
}

interface UiElement {
  typeName: string;
  props: Record<string, unknown>;
}

let session: OpenUiSessionLike | null = null;
let unsubscribe: (() => void) | null = null;
let view = $state<OpenUiViewLike | null>(null);
let loading = $state(true);
let failed = $state(false);
let ready = $state(false);
let loadStarted = false;
let disposed = false;
let lastSource = '';
let lastStreaming = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asElement(value: unknown): UiElement | null {
  if (!isRecord(value)) return null;
  if (value.type !== 'element' || typeof value.typeName !== 'string' || !isRecord(value.props)) return null;
  return { typeName: value.typeName, props: value.props };
}

function toText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function toNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = toNumber(value, fallback);
  return Math.max(min, Math.min(max, number));
}

function toTextList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => toText(item));
}

function toRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value.map((row) => toTextList(row));
}

function childrenOf(props: Record<string, unknown>): unknown[] {
  return Array.isArray(props.children) ? props.children : [];
}

function flexAlign(value: unknown): string {
  if (value === 'center') return 'center';
  if (value === 'end') return 'flex-end';
  if (value === 'start') return 'flex-start';
  return 'stretch';
}

function stackStyle(props: Record<string, unknown>, direction: 'column' | 'row'): string {
  const gap = clampNumber(props.gap, 8, 0, 48);
  const align = flexAlign(props.align);
  if (direction === 'row') {
    const wrap = props.wrap === true ? 'wrap' : 'nowrap';
    return `display:flex;flex-direction:row;gap:${gap}px;align-items:${align};flex-wrap:${wrap};`;
  }
  return `display:flex;flex-direction:column;gap:${gap}px;align-items:${align};`;
}

function badgeTone(value: unknown): string {
  if (value === 'info' || value === 'success' || value === 'warning' || value === 'danger') return value;
  return 'neutral';
}

function buttonVariant(value: unknown): string {
  if (value === 'outline' || value === 'ghost') return value;
  return 'solid';
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

function readFieldFor(props: Record<string, unknown>, key: string): OpenUiFieldLike | null {
  return session?.readField(props[key]) ?? null;
}

function fieldText(field: OpenUiFieldLike | null, fallback: unknown): string {
  const value = field ? field.value : fallback;
  return toText(value);
}

function fieldBoolean(field: OpenUiFieldLike | null, fallback: unknown): boolean {
  const value = field ? field.value : fallback;
  return value === true;
}

function selectOptions(raw: unknown, current: string): string[] {
  const options = toTextList(raw);
  if (current && !options.includes(current)) return [current, ...options];
  return options;
}

function applyEffects(effects: OpenUiActionEffect[]): void {
  for (const effect of effects) {
    if (effect.type === 'continue_conversation') {
      onAssistant?.(effect.message);
    } else if (effect.type === 'open_url') {
      const url = safeHttpUrl(effect.url);
      if (url && typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } else if (effect.type === 'copy_to_clipboard') {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (clipboard?.writeText) {
        void clipboard.writeText(effect.text).catch(() => {});
      }
    }
  }
}

function handleAction(action: unknown): void {
  if (!session || streaming) return;
  let effects: OpenUiActionEffect[] = [];
  try {
    effects = session.runAction(action);
  } catch {
    effects = [];
  }
  applyEffects(effects);
}

function applyProps(): void {
  if (!session) return;
  const nextStreaming = streaming === true;
  if (source === lastSource && nextStreaming === lastStreaming) return;
  lastSource = source;
  lastStreaming = nextStreaming;
  try {
    view = session.update(source, nextStreaming);
  } catch {
    failed = true;
  }
}

async function loadSession(): Promise<void> {
  if (loadStarted) return;
  loadStarted = true;
  try {
    const runtime = await import('../../theia/openui/runtime.ts');
    if (disposed) return;
    const created = runtime.createOpenUiSession();
    unsubscribe = created.subscribe(() => {
      view = created.getView();
    });
    session = created;
    const initialStreaming = streaming === true;
    lastSource = source;
    lastStreaming = initialStreaming;
    view = created.update(source, initialStreaming);
    loading = false;
    ready = true;
  } catch {
    if (!disposed) failed = true;
  } finally {
    if (!disposed) loading = false;
  }
}

$effect(() => {
  source;
  streaming;
  if (!loadStarted) {
    void loadSession();
    return;
  }
  if (!ready) return;
  applyProps();
});

onDestroy(() => {
  disposed = true;
  unsubscribe?.();
  unsubscribe = null;
  session?.dispose();
  session = null;
});

const showFallback = $derived(
  failed || (!loading && !streaming && source.trim().length > 0 && view !== null && view.tree === null),
);
const showLoading = $derived(!showFallback && (loading || (streaming && (!view || view.tree === null))));
</script>

{#snippet renderNode(value: unknown)}
  {@const node = asElement(value)}
  {#if node}
    {@const props = node.props}
    {#if node.typeName === 'Card'}
      <section class="theia-openui-card">
        {#if typeof props.title === 'string' && props.title}
          <h3 class="theia-openui-card-title">{props.title}</h3>
        {/if}
        <div class="theia-openui-card-body">
          {#each childrenOf(props) as child, index (index)}
            {@render renderNode(child)}
          {/each}
        </div>
      </section>
    {:else if node.typeName === 'Col'}
      <div class="theia-openui-col" style={stackStyle(props, 'column')}>
        {#each childrenOf(props) as child, index (index)}
          {@render renderNode(child)}
        {/each}
      </div>
    {:else if node.typeName === 'Row'}
      <div class="theia-openui-row" style={stackStyle(props, 'row')}>
        {#each childrenOf(props) as child, index (index)}
          {@render renderNode(child)}
        {/each}
      </div>
    {:else if node.typeName === 'Title'}
      <div
        class="theia-openui-title"
        role="heading"
        aria-level={toNumber(props.level, 2)}
        data-level={String(toNumber(props.level, 2))}
      >
        {toText(props.text)}
      </div>
    {:else if node.typeName === 'Text'}
      <p class="theia-openui-text" class:theia-openui-text--muted={props.muted === true}>
        {#if Array.isArray(props.content)}
          {#each props.content as part, index (index)}
            {#if typeof part === 'string'}
              {part}
            {:else}
              {@render renderNode(part)}
            {/if}
          {/each}
        {:else}
          {toText(props.content)}
        {/if}
      </p>
    {:else if node.typeName === 'Caption'}
      <p class="theia-openui-caption">{toText(props.text)}</p>
    {:else if node.typeName === 'Badge'}
      <span class="theia-openui-badge" data-tone={badgeTone(props.tone)}>{toText(props.text)}</span>
    {:else if node.typeName === 'List'}
      {#if props.ordered === true}
        <ol class="theia-openui-list">
          {#each toTextList(props.items) as item, index (index)}
            <li>{item}</li>
          {/each}
        </ol>
      {:else}
        <ul class="theia-openui-list">
          {#each toTextList(props.items) as item, index (index)}
            <li>{item}</li>
          {/each}
        </ul>
      {/if}
    {:else if node.typeName === 'Table'}
      {@const columns = toTextList(props.columns)}
      {@const rows = toRows(props.rows)}
      <div class="theia-openui-table-wrap">
        <table class="theia-openui-table">
          {#if columns.length > 0}
            <thead>
              <tr>
                {#each columns as column, index (index)}
                  <th scope="col">{column}</th>
                {/each}
              </tr>
            </thead>
          {/if}
          <tbody>
            {#each rows as row, rowIndex (rowIndex)}
              <tr>
                {#each row as cell, cellIndex (cellIndex)}
                  <td>{cell}</td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else if node.typeName === 'Button'}
      <button
        type="button"
        class="theia-openui-button"
        data-variant={buttonVariant(props.variant)}
        disabled={streaming || props.disabled === true}
        onclick={() => handleAction(props.action)}
      >
        {toText(props.label)}
      </button>
    {:else if node.typeName === 'Input'}
      {@const field = readFieldFor(props, 'value')}
      <label class="theia-openui-field">
        {#if typeof props.label === 'string' && props.label}
          <span class="theia-openui-label">{props.label}</span>
        {/if}
        <input
          class="theia-openui-input"
          type="text"
          value={fieldText(field, props.value)}
          placeholder={toText(props.placeholder)}
          disabled={streaming}
          oninput={(event) => field?.set(event.currentTarget.value)}
        />
      </label>
    {:else if node.typeName === 'TextArea'}
      {@const field = readFieldFor(props, 'value')}
      <label class="theia-openui-field">
        {#if typeof props.label === 'string' && props.label}
          <span class="theia-openui-label">{props.label}</span>
        {/if}
        <textarea
          class="theia-openui-textarea"
          rows={clampNumber(props.rows, 3, 1, 12)}
          value={fieldText(field, props.value)}
          placeholder={toText(props.placeholder)}
          disabled={streaming}
          oninput={(event) => field?.set(event.currentTarget.value)}
        ></textarea>
      </label>
    {:else if node.typeName === 'Checkbox'}
      {@const field = readFieldFor(props, 'value')}
      <label class="theia-openui-checkbox-field">
        <input
          class="theia-openui-checkbox"
          type="checkbox"
          checked={fieldBoolean(field, props.value)}
          disabled={streaming}
          onchange={(event) => field?.set(event.currentTarget.checked)}
        />
        {#if typeof props.label === 'string' && props.label}
          <span class="theia-openui-label">{props.label}</span>
        {/if}
      </label>
    {:else if node.typeName === 'Select'}
      {@const field = readFieldFor(props, 'value')}
      {@const current = fieldText(field, props.value)}
      {@const options = selectOptions(props.options, current)}
      <label class="theia-openui-field">
        {#if typeof props.label === 'string' && props.label}
          <span class="theia-openui-label">{props.label}</span>
        {/if}
        <select
          class="theia-openui-select"
          value={current}
          disabled={streaming}
          onchange={(event) => field?.set(event.currentTarget.value)}
        >
          {#each options as option, index (index)}
            <option value={option}>{option}</option>
          {/each}
        </select>
      </label>
    {:else if node.typeName === 'Divider'}
      <hr class="theia-openui-divider" />
    {:else if node.typeName === 'Link'}
      {@const href = safeHttpUrl(props.href)}
      {#if href}
        <a class="theia-openui-link" href={href} target="_blank" rel="noopener noreferrer">{toText(props.label)}</a>
      {:else}
        <span class="theia-openui-link theia-openui-link--disabled">{toText(props.label)}</span>
      {/if}
    {:else if node.typeName === 'HtmlView'}
      <TheiaHtmlPreview html={toText(props.html)} title={toText(props.title) || undefined} />
    {/if}
  {:else if typeof value === 'string'}
    {value}
  {/if}
{/snippet}

<div class="theia-openui" class:theia-openui--streaming={streaming}>
  {#if showFallback}
    <p class="theia-openui-fallback-caption">{$translate('theia.openui_fallback')}</p>
    <pre class="theia-openui-fallback">{source}</pre>
  {:else if showLoading}
    <div class="theia-openui-loading" role="status" aria-label={$translate('theia.openui_rendering')}>
      <span class="theia-openui-loading-dot"></span>
      <span class="theia-openui-loading-dot"></span>
      <span class="theia-openui-loading-dot"></span>
    </div>
  {:else if view?.tree}
    {@render renderNode(view.tree)}
  {/if}
</div>

<style>
  .theia-openui {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 0.92rem;
    line-height: 1.45;
  }
  .theia-openui-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
    background: var(--bg-elevated);
    padding: 12px;
  }
  .theia-openui-card-title {
    margin: 0;
    color: var(--text-primary);
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 700;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .theia-openui-card-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .theia-openui-col,
  .theia-openui-row {
    min-width: 0;
    max-width: 100%;
  }
  .theia-openui-title {
    color: var(--text-primary);
    font-family: var(--font-display);
    font-weight: 700;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .theia-openui-title[data-level='1'] {
    font-size: 1.15rem;
  }
  .theia-openui-title[data-level='2'] {
    font-size: 1.02rem;
  }
  .theia-openui-title[data-level='3'] {
    font-size: 0.92rem;
  }
  .theia-openui-text {
    margin: 0;
    color: var(--text-primary);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .theia-openui-text--muted {
    color: var(--text-secondary);
  }
  .theia-openui-caption {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.78rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
  .theia-openui-badge {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    padding: 2px 8px;
    font-size: 0.72rem;
    font-weight: 600;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-openui-badge[data-tone='info'],
  .theia-openui-badge[data-tone='success'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-openui-badge[data-tone='warning'] {
    background: var(--bg-secondary);
    color: var(--warning);
  }
  .theia-openui-badge[data-tone='danger'] {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-openui-list {
    margin: 0;
    padding-left: 1.2em;
    color: var(--text-primary);
  }
  .theia-openui-list li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }
  .theia-openui-table-wrap {
    max-width: 100%;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
  }
  .theia-openui-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.82rem;
  }
  .theia-openui-table th,
  .theia-openui-table td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  .theia-openui-table th {
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-weight: 600;
  }
  .theia-openui-table td {
    color: var(--text-primary);
  }
  .theia-openui-table tbody tr:last-child td {
    border-bottom: 0;
  }
  .theia-openui-button {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-primary);
    padding: 6px 14px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      border-color var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-openui-button[data-variant='solid'] {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-openui-button[data-variant='solid']:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-openui-button[data-variant='outline'] {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }
  .theia-openui-button[data-variant='ghost'] {
    border-color: transparent;
    background: none;
    color: var(--text-secondary);
  }
  .theia-openui-button:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-openui-button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .theia-openui-button:focus-visible,
  .theia-openui-link:focus-visible,
  .theia-openui-input:focus-visible,
  .theia-openui-textarea:focus-visible,
  .theia-openui-select:focus-visible,
  .theia-openui-checkbox:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-openui-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
  }
  .theia-openui-label {
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.3;
  }
  .theia-openui-input,
  .theia-openui-textarea,
  .theia-openui-select {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 6px 8px;
    font: inherit;
    font-size: 0.85rem;
    line-height: 1.4;
  }
  .theia-openui-textarea {
    min-height: 60px;
    resize: vertical;
  }
  .theia-openui-input:focus,
  .theia-openui-textarea:focus,
  .theia-openui-select:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .theia-openui-input:disabled,
  .theia-openui-textarea:disabled,
  .theia-openui-select:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .theia-openui-checkbox-field {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    cursor: pointer;
  }
  .theia-openui-checkbox {
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--accent);
  }
  .theia-openui-checkbox:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .theia-openui-divider {
    width: 100%;
    margin: 2px 0;
    border: 0;
    border-top: 1px solid var(--border);
  }
  .theia-openui-link {
    align-self: flex-start;
    color: var(--link);
    font-weight: 600;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .theia-openui-link:hover {
    color: var(--link-hover);
    text-decoration: underline;
  }
  .theia-openui-link--disabled {
    color: var(--text-muted);
    font-weight: 400;
  }
  .theia-openui-loading {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 0;
  }
  .theia-openui-loading-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--text-muted);
    animation: theia-openui-pulse 1.1s var(--ease-standard) infinite;
  }
  .theia-openui-loading-dot:nth-child(2) {
    animation-delay: 0.15s;
  }
  .theia-openui-loading-dot:nth-child(3) {
    animation-delay: 0.3s;
  }
  @keyframes theia-openui-pulse {
    0%,
    80%,
    100% {
      opacity: 0.3;
    }
    40% {
      opacity: 1;
    }
  }
  .theia-openui-fallback-caption {
    margin: 0 0 4px;
    color: var(--text-muted);
    font-size: 0.72rem;
    line-height: 1.35;
  }
  .theia-openui-fallback {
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
  @media (prefers-reduced-motion: reduce) {
    .theia-openui-loading-dot {
      animation: none;
      opacity: 0.6;
    }
    .theia-openui-button {
      transition: none;
    }
  }
</style>
