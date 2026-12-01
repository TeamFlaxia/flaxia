<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
// Arcade-style round action button. Reused for timeline "open in Arcade" and
// Arcade fullscreen. 44px+ touch target; icon-only with accessible name.
import { iconHtml } from '../../post/icon-html.ts';

interface Props {
  icon?: string;
  label: string;
  title?: string;
  size?: number;
  onClick: (event: MouseEvent) => void;
}

let { icon = 'maximize', label, title, size = 22, onClick }: Props = $props();
</script>

<button
  type="button"
  class="arcade-round-btn"
  aria-label={label}
  title={title ?? label}
  onclick={(event) => {
    event.stopPropagation();
    onClick(event);
  }}
>
  <span class="arcade-round-btn-icon" aria-hidden="true">{@html iconHtml(icon, size)}</span>
</button>

<style>
  .arcade-round-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /* WCAG 2.5.5 / Arcade `.arcade-action-btn`: >=44px touch, visually round. */
    width: 52px;
    height: 52px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.15);
    color: rgba(255, 255, 255, 0.8);
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .arcade-round-btn:hover {
    border-color: rgba(255, 255, 255, 0.4);
    background: rgba(255, 255, 255, 0.2);
  }

  .arcade-round-btn:focus-visible {
    outline: 2px solid var(--ring, var(--accent));
    outline-offset: 2px;
  }

  .arcade-round-btn-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
</style>
