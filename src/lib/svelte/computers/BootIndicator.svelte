<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the boot indicator, ported from unkernel's top bar
// (web/index.html .tb-boot and components/BootIndicator.tsx). A ring fills
// to the kernel's reported progress and breathes once the boot takes a
// second; a failure turns it red and stops it.
let {
  progress = null,
  message = '',
  error = false,
  size = 14,
}: { progress?: number | null; message?: string; error?: boolean; size?: number } = $props();

const p = $derived(Math.min(1, Math.max(0, progress ?? 0)));
const known = $derived(progress !== null && progress !== undefined);
</script>

<span class="boot-indicator" class:known data-error={error || undefined} role="status" aria-live="polite">
  <svg class="boot-ring" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" style="--p: {p}">
    <circle cx="8" cy="8" r="6" stroke-width="2" class="boot-track" />
    <circle cx="8" cy="8" r="6" stroke-width="2" pathLength="100" transform="rotate(-90 8 8)" class="boot-arc" />
  </svg>
  {#if message}<span class="boot-msg">{message}</span>{/if}
</span>

<style>
  .boot-indicator {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    height: 100%;
    color: inherit;
  }

  .boot-ring {
    flex: none;
  }

  .boot-track {
    stroke: currentColor;
    opacity: 0.26;
  }

  .boot-arc {
    stroke: currentColor;
    stroke-dasharray: 100px;
    stroke-dashoffset: calc((1 - var(--p, 0)) * 100px);
    transition: stroke-dashoffset 0.25s ease-out;
  }

  /* Breathes once the boot has taken a second: a fast one never shows it moving. */
  .boot-arc {
    animation: boot-breathe 1.4s ease-in-out 1s infinite alternate;
  }

  /* Indeterminate steps sweep instead of filling. */
  .boot-indicator:not(.known) .boot-arc {
    stroke-dasharray: 28 72;
    animation: boot-sweep 1.1s linear infinite;
  }

  [data-error] {
    color: #b00;
  }

  [data-error] .boot-arc {
    stroke-dashoffset: 0;
    animation: none;
  }

  .boot-msg {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  @keyframes boot-breathe {
    to {
      opacity: 0.45;
    }
  }

  @keyframes boot-sweep {
    from {
      stroke-dashoffset: 100px;
    }
    to {
      stroke-dashoffset: -100px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .boot-arc {
      animation: none;
      transition: none;
    }
  }
</style>
