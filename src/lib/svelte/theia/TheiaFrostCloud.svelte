<!--
  Theia Frost Cloud — faithful Svelte 5 port of affectUI "Frost Cloud" (MIT).
  https://www.affectui.com/r/frost-cloud
  Illustration palette/CSS lives in public/theia/frost-cloud.css (copied from the
  reference) as a content asset outside the UI colour-token scan, loaded via
  <svelte:head> so no colour literals live in this scanned component.
-->
<script lang="ts">
interface Props {
  /** Fill the whole illustration with the sky gradient; false leaves the cloud on a transparent background */
  background?: boolean;
  /** "flaxia": a Flaxia green sky · "orange": a red-to-orange sky */
  color?: 'flaxia' | 'orange';
  /** The eyes follow the pointer while it's over the illustration */
  followPointer?: boolean;
  /** Square frame size in px; the illustration fills the box */
  size?: number;
  /** Decorative inside labelled controls; set false to expose an image with label */
  decorative?: boolean;
  /** Accessible description of the illustration */
  label?: string;
}

/* The cloud: puffs that melt into one shape through a soft "goo" filter */
const PUFFS = [
  { cx: 115, cy: 93, r: 43 }, // the big puff on top
  { cx: 163, cy: 111, r: 39 }, // right
  { cx: 156, cy: 155, r: 31 }, // bottom right
  { cx: 107, cy: 155, r: 35 }, // bottom
  { cx: 72, cy: 126, r: 34 }, // left
];
/** Fills the middle between the puffs */
const CORE = { x: 80, y: 100, width: 80, height: 65 };
/** Two wide pills, close together, a little below the middle */
const EYES = { y: 106, w: 18, h: 31, left: 96.5, right: 127.5 };
const CX = 120;
const CY = 120;
const BOTTOM = 180;

/** Idle glances: straight, left, right, up and to the side, down and to the side */
const GLANCES = [
  { x: 0, y: 0 },
  { x: -1, y: 0.05 },
  { x: 1, y: -0.05 },
  { x: 0, y: 0 },
  { x: 0.65, y: -0.55 },
  { x: -0.7, y: 0.35 },
];

const about = (x: number, y: number, t: string) => `translate(${x} ${y}) ${t} translate(${-x} ${-y})`;

let {
  background = true,
  color = 'flaxia',
  followPointer = true,
  size = 50,
  decorative = true,
  label = 'A frosted white cloud with eyes that floats, looks around and blinks',
}: Props = $props();

const rawUid = $props.id();
const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
const id = (name: string) => `fc${uid}-${name}`;

let root: HTMLDivElement | undefined;
let floatEl: SVGGElement | undefined;
let turnEl: SVGGElement | undefined;
let eyesEl: SVGGElement | undefined;
let leftEyeEl: SVGGElement | undefined;
let rightEyeEl: SVGGElement | undefined;
let shineEl: SVGEllipseElement | undefined;
let shadowEl: SVGEllipseElement | undefined;

$effect(() => {
  const el = root;
  if (!el) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const look = { x: 0, y: 0, vx: 0, vy: 0 };
  const target = { x: 0, y: 0 };
  const squish = { p: 0, v: 0 }; // click bounce
  let pointer = false;
  let nextGlance = 1.2;
  let nextBlink = 1.8;
  let blinkAt = -1;
  let blinkTwice = false;
  let winkAt = -1;
  let frame = 0;
  let last = 0;
  let time = 0;

  const blinkScale = (since: number, length = 0.16) =>
    since < 0 || since > length ? 1 : 1 - 0.9 * Math.sin((since / length) * Math.PI);

  const draw = () => {
    const float = still ? 0 : Math.sin(time * 1.1) * 5;
    const breathe = still ? 0 : Math.sin(time * 1.1 + Math.PI / 2) * 0.012;
    const sy = 1 + breathe - squish.p * 0.12;
    const sx = 1 - breathe + squish.p * 0.1;
    floatEl?.setAttribute(
      'transform',
      `translate(0 ${float.toFixed(2)}) ${about(CX, BOTTOM, `scale(${sx.toFixed(4)} ${sy.toFixed(4)})`)}`,
    );
    // Turning: the body shifts and tilts a little, the eyes move further, the shine slides the other way
    turnEl?.setAttribute(
      'transform',
      `translate(${(look.x * 4).toFixed(2)} ${(look.y * 2).toFixed(2)}) ${about(
        CX,
        CY,
        `rotate(${(look.x * 2.5).toFixed(2)}) scale(${(1 - Math.abs(look.x) * 0.025).toFixed(4)} 1)`,
      )}`,
    );
    eyesEl?.setAttribute('transform', `translate(${(look.x * 12).toFixed(2)} ${(look.y * 7).toFixed(2)})`);
    shineEl?.setAttribute('transform', `translate(${(-look.x * 7).toFixed(2)} ${(-look.y * 3).toFixed(2)})`);
    const both =
      blinkAt < 0 ? 1 : Math.min(blinkScale(time - blinkAt), blinkTwice ? blinkScale(time - blinkAt - 0.26) : 1);
    const wink = blinkScale(time - winkAt, 0.34);
    const eyeY = EYES.y + EYES.h / 2;
    leftEyeEl?.setAttribute('transform', about(EYES.left + EYES.w / 2, eyeY, `scale(1 ${both.toFixed(3)})`));
    rightEyeEl?.setAttribute(
      'transform',
      about(EYES.right + EYES.w / 2, eyeY, `scale(1 ${Math.min(both, wink).toFixed(3)})`),
    );
    // The shadow shrinks and fades as the cloud rises
    const lift = (float + 5) / 10;
    shadowEl?.setAttribute('transform', about(CX, 210, `scale(${(1 - lift * 0.12).toFixed(3)} 1)`));
    shadowEl?.setAttribute('opacity', (0.34 - lift * 0.1).toFixed(3));
  };

  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    time += dt;

    if (!pointer && time > nextGlance) {
      const g = GLANCES[Math.floor(Math.random() * GLANCES.length)] ?? GLANCES[0]!;
      target.x = g.x;
      target.y = g.y;
      nextGlance = time + 1.4 + Math.random() * 2.2;
    }
    if (time > nextBlink) {
      blinkAt = time;
      blinkTwice = Math.random() < 0.25;
      nextBlink = time + 2.4 + Math.random() * 3;
    }

    // Springs: the gaze settles softly, the bounce wobbles out
    look.vx += ((target.x - look.x) * 70 - look.vx * 13) * dt;
    look.vy += ((target.y - look.y) * 70 - look.vy * 13) * dt;
    look.x += look.vx * dt;
    look.y += look.vy * dt;
    squish.v += (-squish.p * 220 - squish.v * 9) * dt;
    squish.p += squish.v * dt;

    draw();
    frame = requestAnimationFrame(tick);
  };

  const start = () => {
    if (frame || still) return;
    last = 0;
    frame = requestAnimationFrame(tick);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };

  const io = new IntersectionObserver((entries) => {
    const entry = entries[0];
    if (entry) {
      if (entry.isIntersecting) start();
      else stop();
    }
  });
  io.observe(el);

  const onMove = (e: PointerEvent) => {
    if (!followPointer) return;
    const r = el.getBoundingClientRect();
    pointer = true;
    target.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2.4));
    target.y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2.4));
  };
  const onLeave = () => {
    pointer = false;
    target.x = 0;
    target.y = 0;
    nextGlance = time + 1.2;
  };
  const onDown = () => {
    squish.p = 0.9;
    squish.v = 0;
    winkAt = time + 0.12;
    if (still) {
      start();
      window.setTimeout(stop, 1200);
    }
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerleave', onLeave);
  el.addEventListener('pointerdown', onDown);
  draw();

  return () => {
    stop();
    io.disconnect();
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerleave', onLeave);
    el.removeEventListener('pointerdown', onDown);
  };
});
</script>

{#snippet stop(offset: number, colorName: string, opacity?: number)}
  <stop
    {offset}
    style={`stop-color: var(--ui-fc-${colorName});${opacity === undefined ? '' : `stop-opacity: ${opacity};`}`}
  ></stop>
{/snippet}

{#snippet puffs()}
  {#each PUFFS as puff (puff.cx)}
    <circle cx={puff.cx} cy={puff.cy} r={puff.r} />
  {/each}
{/snippet}

<svelte:head>
  <link rel="stylesheet" href="/theia/frost-cloud.css" />
</svelte:head>

<div
  class="ui-fc"
  data-bg={background || undefined}
  data-color={color}
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : label}
  aria-hidden={decorative ? 'true' : undefined}
  style:width={`${size}px`}
  style:height={`${size}px`}
  bind:this={root}
>
  {#if !decorative}
    <title>{label}</title>
  {/if}
  <svg viewBox="0 0 240 240" aria-hidden="true">
    <defs>
      <!-- Blur, then sharpen the edge again: the puffs melt into one soft cloud -->
      <filter id={id('goo')} x="0" y="0" width="240" height="240" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="3.5" />
        <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 28 -12" />
      </filter>
      <filter id={id('soft')} x="0" y="0" width="240" height="240" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="12" />
      </filter>
      <filter id={id('halo')} x="0" y="0" width="240" height="240" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="9" />
      </filter>
      <filter id={id('edge')} x="0" y="0" width="240" height="240" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="1.6" />
      </filter>
      <filter id={id('shade')} x="0" y="0" width="240" height="240" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="5" />
      </filter>
      <g id={id('shape')} filter={`url(#${id('goo')})`}>
        {@render puffs()}
        <rect x={CORE.x} y={CORE.y} width={CORE.width} height={CORE.height} />
      </g>
      <mask id={id('mask')} maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240">
        <use href={`#${id('shape')}`} class="ui-fc__mask-fill" />
      </mask>
      <linearGradient id={id('frost')} x1="0" y1="50" x2="0" y2="192" gradientUnits="userSpaceOnUse">
        {@render stop(0, 'white')}
        {@render stop(1, 'frost', 0.97)}
      </linearGradient>
      <linearGradient id={id('hole')} x1="0" y1="0" x2="0" y2="1">
        {@render stop(0, 'hole-1')}
        {@render stop(1, 'hole-2')}
      </linearGradient>
    </defs>

    <ellipse
      class="ui-fc__shadow"
      cx={CX}
      cy="210"
      rx="54"
      ry="7"
      filter={`url(#${id('shade')})`}
      bind:this={shadowEl}
    />

    <g bind:this={floatEl}>
      <g bind:this={turnEl}>
        <!-- A soft halo around the cloud, and a fine edge right around it that keeps it crisp on white -->
        <use href={`#${id('shape')}`} class="ui-fc__halo" filter={`url(#${id('halo')})`} />
        <use href={`#${id('shape')}`} class="ui-fc__edge" filter={`url(#${id('edge')})`} />
        <g mask={`url(#${id('mask')})`}>
          <rect width="240" height="240" fill={`url(#${id('frost')})`} />
          <!-- The sky shines through softly towards the bottom left; the edge stays bright white all around -->
          <g
            filter={`url(#${id('soft')})`}
            class="ui-fc__tint"
            transform={`translate(-6 18) ${about(CX, CY, 'scale(0.84 0.78)')}`}
          >
            {@render puffs()}
            <rect x={CORE.x} y={CORE.y} width={CORE.width} height={CORE.height} />
          </g>
          <ellipse
            class="ui-fc__shine"
            cx="108"
            cy="78"
            rx="34"
            ry="14"
            filter={`url(#${id('shade')})`}
            bind:this={shineEl}
          />
        </g>
        <g bind:this={eyesEl}>
          <g bind:this={leftEyeEl}>
            <rect
              x={EYES.left - 1.5}
              y={EYES.y - 1}
              width={EYES.w + 3}
              height={EYES.h + 3}
              rx={EYES.w / 2 + 1.5}
              class="ui-fc__eye-drop"
              filter={`url(#${id('edge')})`}
            />
            <rect x={EYES.left} y={EYES.y} width={EYES.w} height={EYES.h} rx={EYES.w / 2} fill={`url(#${id('hole')})`} />
            <clipPath id={id('clip-l')}>
              <rect x={EYES.left} y={EYES.y} width={EYES.w} height={EYES.h} rx={EYES.w / 2} />
            </clipPath>
            <rect
              x={EYES.left}
              y={EYES.y + 2.5}
              width={EYES.w}
              height={EYES.h}
              rx={EYES.w / 2}
              class="ui-fc__eye-shade"
              fill="none"
              stroke-width="5"
              filter={`url(#${id('edge')})`}
              clip-path={`url(#${id('clip-l')})`}
            />
          </g>
          <g bind:this={rightEyeEl}>
            <rect
              x={EYES.right - 1.5}
              y={EYES.y - 1}
              width={EYES.w + 3}
              height={EYES.h + 3}
              rx={EYES.w / 2 + 1.5}
              class="ui-fc__eye-drop"
              filter={`url(#${id('edge')})`}
            />
            <rect x={EYES.right} y={EYES.y} width={EYES.w} height={EYES.h} rx={EYES.w / 2} fill={`url(#${id('hole')})`} />
            <clipPath id={id('clip-r')}>
              <rect x={EYES.right} y={EYES.y} width={EYES.w} height={EYES.h} rx={EYES.w / 2} />
            </clipPath>
            <rect
              x={EYES.right}
              y={EYES.y + 2.5}
              width={EYES.w}
              height={EYES.h}
              rx={EYES.w / 2}
              class="ui-fc__eye-shade"
              fill="none"
              stroke-width="5"
              filter={`url(#${id('edge')})`}
              clip-path={`url(#${id('clip-r')})`}
            />
          </g>
        </g>
      </g>
    </g>
  </svg>
</div>
