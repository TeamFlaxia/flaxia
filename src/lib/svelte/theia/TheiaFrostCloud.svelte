<script lang="ts">
// Frost Cloud mark — geometry adapted from affectUI "Frost Cloud" (MIT).
// https://www.affectui.com/r/frost-cloud
// Puffs and core are tightened slightly so the cloud and eye cutouts stay
// legible at 28–44px. Static by design: no animation, gradients, or filters.
let {
  size = 32,
  decorative = true,
  label = 'Theia',
}: {
  size?: number;
  decorative?: boolean;
  label?: string;
} = $props();

const uid = $props.id();
const maskId = `theia-frost-cloud-mask-${uid}`;
</script>

{#snippet cloud()}
  <circle cx="115.5" cy="95.7" r="39" />
  <circle cx="158.7" cy="111.9" r="35" />
  <circle cx="152.4" cy="151.5" r="28" />
  <circle cx="108.3" cy="151.5" r="32" />
  <circle cx="76.8" cy="125.4" r="31" />
  <rect x="83" y="103" width="74" height="60" rx="14" />
{/snippet}

<svg
  class="theia-frost-cloud"
  width={size}
  height={size}
  viewBox="0 0 240 240"
  role={decorative ? undefined : 'img'}
  aria-hidden={decorative ? 'true' : undefined}
  aria-label={decorative ? undefined : label}
  focusable="false"
>
  {#if !decorative}
    <title>{label}</title>
  {/if}
  <defs>
    <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240">
      <g fill="white">
        {@render cloud()}
      </g>
      <g fill="black">
        <rect x="92" y="100" width="22" height="38" rx="11" />
        <rect x="126" y="100" width="22" height="38" rx="11" />
      </g>
    </mask>
  </defs>
  <g mask={`url(#${maskId})`}>
    <g class="theia-frost-cloud__stroke">
      {@render cloud()}
    </g>
    <g class="theia-frost-cloud__fill">
      {@render cloud()}
    </g>
  </g>
</svg>

<style>
  .theia-frost-cloud {
    display: block;
    flex: none;
    overflow: hidden;
  }
  .theia-frost-cloud__stroke {
    fill: none;
    stroke: var(--accent-text);
    stroke-width: 14;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .theia-frost-cloud__fill {
    fill: var(--accent-soft);
  }
</style>
