<script lang="ts">
// SPDX-License-Identifier: AGPL-3.0-only
// Flaxia Computers: an app's or a group's glyph, ported from unkernel's
// AppGlyph (web/src/components/icons.tsx, MIT, Copyright (C) 2026 Pooya
// Parsa <pooya@pi0.io>).
//
// `icon` is a registry value (apps/types.ts AppIcon): a character, or an
// AppIcon whose `svg` is static markup written in this repository. It is
// never user input, so the pictogram is set as {@html}; a character is
// rendered as text, never as markup.
import type { AppIcon } from '../../computers/apps/types.ts';

interface Props {
  icon?: string | AppIcon;
  /** The glyph's box, px: the SVG's width and height, or the character's font size. */
  size?: number;
  class?: string;
}

// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
let { icon, size = 16, class: className = '' }: Props = $props();

// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
const pictogram = $derived(typeof icon === 'object' && icon !== null ? icon : null);
// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
const character = $derived(typeof icon === 'string' ? icon : '');
</script>

{#if pictogram}
  <svg
    class={className}
    width={size}
    height={size}
    viewBox={pictogram.viewBox ?? '0 0 24 24'}
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    {@html pictogram.svg}
  </svg>
{:else if character}
  <span
    class="app-glyph-text {className}"
    style:font-size="{size}px"
    style:width="{size}px"
    style:height="{size}px"
    aria-hidden="true">{character}</span
  >
{/if}

<style>
  .app-glyph-text {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    line-height: 1;
    overflow: visible;
  }
</style>
