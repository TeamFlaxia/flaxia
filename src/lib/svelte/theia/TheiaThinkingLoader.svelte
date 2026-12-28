<!--
  Theia thinking loader — ported from affectUI thinking-loader (MIT).
  https://www.affectui.com/r/thinking-loader.json
-->
<script lang="ts">
type DoneLabel = string | ((seconds: number) => string);

interface Props {
  /** Labels to walk through, one after another */
  phases?: string[];
  /** Time per phase, in ms */
  interval?: number;
  /** Show a specific phase instead of advancing on a timer */
  phase?: number;
  /** Start over after the last phase instead of holding it */
  loop?: boolean;
  /** Finished: the spinner turns into a check and the label into doneLabel */
  done?: boolean;
  /** Label once done — a string, or a function that gets the elapsed seconds */
  doneLabel?: DoneLabel;
  size?: 'sm' | 'md';
  /** 'pill' = bordered capsule, 'plain' = just the spinner and the label */
  variant?: 'pill' | 'plain';
  class?: string;
}

const DEFAULT_PHASES = ['Thinking', 'Searching the web', 'Reading sources', 'Writing response'];
const RAYS = Array.from({ length: 8 }, (_, i) => i);

// 75s reads "1m 15s", a long run "2h 05m" or "3d 4h"
const took = (s: number) => {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};

let {
  phases: phasesProp = DEFAULT_PHASES,
  interval: intervalProp = 2200,
  phase,
  loop = false,
  done = false,
  doneLabel = (s: number) => `Thought for ${took(s)}`,
  size = 'md',
  variant = 'pill',
  class: className = '',
}: Props = $props();

// An empty or missing list still says something; 0 or NaN never spins the timer every frame
const phases = $derived.by(() => {
  const given = Array.isArray(phasesProp) ? phasesProp.map((p) => String(p ?? '')) : [];
  return given.length ? given : DEFAULT_PHASES.slice(0, 1);
});
const interval = $derived.by(() => {
  const ms = Number(intervalProp);
  return Number.isFinite(ms) && ms > 0 ? Math.max(ms, 200) : 2200;
});

let step = $state(0);
let started = $state(Date.now());
let seconds = $state<number | null>(null);

// Read the clock in the same turn that done turns on — and restart when work starts again
const elapsed = $derived(seconds ?? Math.max(1, Math.round((Date.now() - started) / 1000)));
$effect(() => {
  if (done) {
    if (seconds === null) {
      seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
    }
  } else if (seconds !== null) {
    seconds = null;
    started = Date.now();
    step = 0;
  }
});

// Advance through the phases on a timer — unless the phase is controlled
$effect(() => {
  if (done || (phase !== undefined && Number.isFinite(phase)) || phases.length < 2) return;
  const id = window.setInterval(() => {
    step = step + 1 < phases.length ? step + 1 : loop ? 0 : step;
  }, interval);
  return () => window.clearInterval(id);
});

const wanted = $derived(phase !== undefined && Number.isFinite(phase) ? Math.floor(phase) : step);
const index = $derived(Math.min(Math.max(wanted, 0), Math.max(phases.length - 1, 0)));
const label = $derived(
  String((done ? (typeof doneLabel === 'function' ? doneLabel(elapsed) : doneLabel) : phases[index]) ?? ''),
);

// The label on screen and the one rolling out — swapped before the DOM updates so both animate together
let shown = $state({ key: 0, text: label });
let leaving = $state<{ key: number; text: string } | null>(null);
$effect.pre(() => {
  const next = label;
  if (next !== shown.text) {
    leaving = { key: shown.key, text: shown.text };
    shown = { key: shown.key + 1, text: next };
  }
});

// The text box takes the width of the incoming label, so the pill glides to its new size
let root = $state<HTMLSpanElement | null>(null);
let box = $state<HTMLSpanElement | null>(null);
let current = $state<HTMLSpanElement | null>(null);
let measured = false;

// Finished from its first render ("Thought for 12s" in history): never glides, CSS sizes it,
// nothing is measured or observed.
const doneAtMount = done;
const still = $derived(doneAtMount && done && shown.key === 0);

// Width of the label, capped by the room next to the spinner — a label that doesn't fit ends in "…"
function fit(): void {
  const r = root;
  const b = box;
  const c = current;
  if (!r || !b || !c) return;
  // Layout pixels (offset/scroll/client), so it stays right inside CSS zoom/transform (+1 covers rounding)
  const full = c.scrollWidth + 1;
  const parent = r.parentElement;
  // Measured with the box at the label's full width — a parent that wraps around the pill grows with it,
  // so only a container that's really too narrow cuts the label. Without a transition, so the pill still glides.
  const was = { width: b.style.width, transition: b.style.transition };
  b.style.transition = 'none';
  b.style.width = `${full}px`;
  const pad = parent ? getComputedStyle(parent) : null;
  const inner = parent && pad ? parent.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight) : 0;
  const room = parent ? Math.floor(inner - (r.offsetWidth - b.offsetWidth)) : full;
  b.style.width = was.width;
  b.getBoundingClientRect();
  b.style.transition = was.transition;
  const cut = room > 0 && full > room;
  r.toggleAttribute('data-cut', cut);
  b.style.width = `${cut ? room : full}px`;
}

$effect(() => {
  void shown.key;
  const b = box;
  if (!b || still) return;
  if (!measured) b.style.transition = 'none';
  fit();
  if (!measured) {
    b.getBoundingClientRect();
    b.style.transition = '';
    measured = true;
  }
});

// A container that narrows or widens gets the label fitted again
$effect(() => {
  const parent = root?.parentElement;
  if (still || !parent || typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(() => fit());
  ro.observe(parent);
  return () => ro.disconnect();
});
</script>

<span
  bind:this={root}
  class="theia-tl{className ? ` ${className}` : ''}"
  data-size={size}
  data-variant={variant}
  data-done={done || undefined}
  data-still={still || undefined}
  role="status"
  aria-live="polite"
>
  <span class="theia-tl-icon" aria-hidden="true">
    <svg class="theia-tl-spinner" viewBox="0 0 16 16">
      {#each RAYS as i (i)}
        <line
          x1="8"
          y1="1.75"
          x2="8"
          y2="4.75"
          transform={`rotate(${i * 45} 8 8)`}
          style={`animation-delay: ${(i - 8) * 100}ms`}
        />
      {/each}
    </svg>
    <svg class="theia-tl-check" viewBox="0 0 16 16">
      <path d="M3.5 8.4 6.6 11.3 12.5 4.9" pathLength="1" />
    </svg>
  </span>

  <span bind:this={box} class="theia-tl-text">
    {#if leaving}
      {#key leaving.key}
        <span
          class="theia-tl-label theia-tl-label--out"
          aria-hidden="true"
          dir="auto"
          onanimationend={() => (leaving = null)}
        >
          {leaving.text}
        </span>
      {/key}
    {/if}
    {#key shown.key}
      <span
        bind:this={current}
        class="theia-tl-label{shown.key > 0 ? ' theia-tl-label--in' : ''}{!done ? ' theia-tl-shine' : ''}"
        data-text={shown.text}
        title={shown.text}
        dir="auto"
      >
        {shown.text}
      </span>
    {/key}
  </span>
</span>

<style>
  .theia-tl {
    --theia-tl-ink: var(--text-primary);
    --theia-tl-text: var(--text-secondary);
    --theia-tl-ray: var(--text-secondary);
    --theia-tl-bg: var(--bg-elevated);
    --theia-tl-line: var(--border);
    --theia-tl-done: var(--text-primary);
    --theia-tl-ease: var(--ease-out);
    --theia-tl-h: 34px;
    --theia-tl-font: 14px;
    --theia-tl-icon: 15px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    height: var(--theia-tl-h);
    padding: 0 15px 0 12px;
    border: 1px solid var(--theia-tl-line);
    border-radius: 999px;
    background: var(--theia-tl-bg);
    box-shadow: var(--shadow-xs);
    color: var(--theia-tl-text);
    font-family: var(--font-sans);
    font-size: var(--theia-tl-font);
    font-weight: 500;
    line-height: 1;
    letter-spacing: -0.006em;
    max-width: 100%;
    vertical-align: middle;
    -webkit-font-smoothing: antialiased;
  }
  .theia-tl[data-size='sm'] {
    --theia-tl-h: 28px;
    --theia-tl-font: 13px;
    --theia-tl-icon: 13px;
    gap: 7px;
    padding: 0 12px 0 10px;
  }
  .theia-tl[data-variant='plain'] {
    padding: 0;
    border: none;
    background: none;
    box-shadow: none;
  }

  /* Spinner and check share one square and swap with a little scale */
  .theia-tl-icon {
    position: relative;
    flex: none;
    width: var(--theia-tl-icon);
    height: var(--theia-tl-icon);
  }
  .theia-tl-icon svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    transition:
      opacity 240ms ease,
      transform 420ms var(--theia-tl-ease);
  }
  .theia-tl-spinner line {
    stroke: var(--theia-tl-ray);
    stroke-width: 1.6;
    stroke-linecap: round;
    opacity: 0.18;
    animation: theia-tl-ray 800ms linear infinite;
  }
  .theia-tl-check {
    opacity: 0;
    transform: scale(0.6);
    fill: none;
    stroke: var(--theia-tl-done);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .theia-tl-check path {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
  }
  .theia-tl[data-done] .theia-tl-spinner {
    opacity: 0;
    transform: scale(0.6) rotate(-45deg);
  }
  .theia-tl[data-done] .theia-tl-check {
    opacity: 1;
    transform: none;
  }
  .theia-tl[data-done] .theia-tl-check path {
    animation: theia-tl-draw 360ms var(--theia-tl-ease) 120ms forwards;
  }

  /* The text box glides to the width of the incoming label; labels roll through it */
  /* min-width 0: in a narrow container the box gives way and the label ends in "…" */
  .theia-tl-text {
    position: relative;
    display: block;
    min-width: 0;
    height: 1.3em;
    overflow: hidden;
    transition: width 460ms var(--theia-tl-ease);
  }
  .theia-tl-label {
    position: absolute;
    top: 0;
    left: 0;
    line-height: 1.3em;
    white-space: nowrap;
  }
  /* Finished from the start: the label sits in the flow and CSS cuts it with "…" — no measuring */
  .theia-tl[data-still] .theia-tl-text {
    width: auto;
    transition: none;
  }
  .theia-tl[data-still] .theia-tl-label {
    position: static;
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theia-tl[data-cut] .theia-tl-label {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theia-tl[data-done] .theia-tl-label {
    color: var(--theia-tl-ink);
  }
  .theia-tl-label--in {
    animation: theia-tl-in 460ms var(--theia-tl-ease) both;
  }
  .theia-tl-label--out {
    animation: theia-tl-out 320ms var(--theia-tl-ease) both;
  }

  /* A light band sweeps over the label while it works (clip-path keeps it gradient-free) */
  .theia-tl-shine::after {
    content: attr(data-text);
    content: attr(data-text) / '';
    position: absolute;
    inset: 0;
    white-space: nowrap;
    color: var(--theia-tl-ink);
    opacity: 0;
    clip-path: polygon(-25% 0, -5% 0, -5% 100%, -25% 100%);
    animation: theia-tl-sweep 1.8s linear infinite;
    pointer-events: none;
  }

  @keyframes theia-tl-ray {
    0% {
      opacity: 1;
    }
    100% {
      opacity: 0.18;
    }
  }
  @keyframes theia-tl-in {
    from {
      opacity: 0;
      transform: translateY(70%);
      filter: blur(3px);
    }
    to {
      opacity: 1;
      transform: none;
      filter: none;
    }
  }
  @keyframes theia-tl-out {
    from {
      opacity: 1;
      transform: none;
      filter: none;
    }
    to {
      opacity: 0;
      transform: translateY(-70%);
      filter: blur(3px);
    }
  }
  @keyframes theia-tl-draw {
    to {
      stroke-dashoffset: 0;
    }
  }
  @keyframes theia-tl-sweep {
    0% {
      clip-path: polygon(-25% 0, -5% 0, -5% 100%, -25% 100%);
      opacity: 0;
    }
    10% {
      opacity: 0.85;
    }
    90% {
      opacity: 0.85;
    }
    100% {
      clip-path: polygon(105% 0, 125% 0, 125% 100%, 105% 100%);
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .theia-tl *,
    .theia-tl *::after {
      animation-duration: 1ms !important;
      animation-delay: 0ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 1ms !important;
    }
    .theia-tl-spinner line {
      opacity: 0.6;
    }
    .theia-tl-shine::after {
      display: none;
    }
    .theia-tl-check path {
      stroke-dashoffset: 0;
    }
  }
</style>
