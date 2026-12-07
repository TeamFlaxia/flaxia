// SPDX-License-Identifier: AGPL-3.0-only
// Icon artwork ported from unkernel (MIT, Copyright (C) 2026 Pooya Parsa).
//
// Flaxia Computers shell icons: trusted, static inner SVG markup for a 24x24
// viewBox (the unkernel mark uses 32x32), drawn in currentColor. `icon()` wraps
// an entry in a complete <svg> string; the markup is rendered with {@html}.

/** Options for the window tiling icon: which half the window snaps to. */
export interface TileIconOptions {
  side?: 'left' | 'right';
}

/** Options for the network globe: `off` strikes it through. */
export interface NetIconOptions {
  off?: boolean;
}

/** Tailscale's state, which changes the shape of its dot grid. */
export type TailscaleKind = 'ok' | 'pending' | 'attention' | 'error' | 'off';

/** Options for the Tailscale mark. */
export interface TailscaleMarkOptions {
  kind?: TailscaleKind;
}

/** Options for the speaker: sound `waves`, or a cross when `muted`. */
export interface SpeakerIconOptions {
  waves?: boolean;
  muted?: boolean;
}

/** Options for the fullscreen control: corners out, or in while `on`. */
export interface FullscreenIconOptions {
  on?: boolean;
}

/** The icons that take options, and the type each one accepts. */
export interface ComputersIconOptionsMap {
  tile: TileIconOptions;
  net: NetIconOptions;
  tailscale: TailscaleMarkOptions;
  speaker: SpeakerIconOptions;
  fullscreen: FullscreenIconOptions;
  audio: SpeakerIconOptions;
}

/** Every icon the Computers shell can draw. */
export type ComputersIconName =
  | 'mark'
  | 'sys'
  | 'log'
  | 'mem'
  | 'cpu'
  | 'ram'
  | 'gpu'
  | 'disk'
  | 'pause'
  | 'reboot'
  | 'power'
  | 'play'
  | 'error'
  | 'display'
  | 'desktop'
  | 'wallpaper'
  | 'prompt'
  | 'docs'
  | 'preview'
  | 'grid'
  | 'plus'
  | 'min'
  | 'max'
  | 'unmax'
  | 'tile'
  | 'close'
  | 'chevron'
  | 'copy'
  | 'check'
  | 'transfer'
  | 'triangle'
  | 'activity'
  | 'control'
  | 'net'
  | 'tailscale'
  | 'layers'
  | 'keys'
  | 'plug'
  | 'broadcast'
  | 'usb'
  | 'bluetooth'
  | 'speaker'
  | 'mic'
  | 'camera'
  | 'shuffle'
  | 'pin'
  | 'external'
  | 'search'
  | 'fullscreen'
  | 'pointer'
  | 'trackpad'
  | 'keyboard'
  | 'gamepad'
  | 'rotate'
  | 'terminal'
  | 'explore'
  | 'game'
  | 'trash'
  | 'monitor'
  | 'warning'
  | 'audio'
  | 'lock';

/** The names whose registry entry is a function of options. */
export type ParametricComputersIconName = keyof ComputersIconOptionsMap;

/** One registry entry: static inner markup, or a renderer for a parametric icon. */
export type ComputersIconEntry<K extends ComputersIconName = ComputersIconName> = K extends ParametricComputersIconName
  ? (opts?: ComputersIconOptionsMap[K]) => string
  : string;

/** The registry, with each parametric icon typed for its own options. */
export type ComputersIconRegistry = {
  [K in ComputersIconName]: ComputersIconEntry<K>;
};

/** A square with its left or right half filled: snap a window to that half. */
export function tileIcon(opts: TileIconOptions = {}): string {
  const x = opts.side === 'right' ? 13 : 7;
  return `<rect x="4.5" y="5.5" width="15" height="13" rx="1.5" /><rect x="${x}" y="8" width="4" height="8" rx=".5" fill="currentColor" stroke="none" />`;
}

/** A globe (the network), struck through when it is off. */
export function netIcon(opts: NetIconOptions = {}): string {
  return `<circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />${opts.off ? '<path d="M4 4l16 16" />' : ''}`;
}

/**
 * Tailscale's mark: a 3x3 grid of dots (the middle row and the centre of the
 * bottom row solid, the others faint). `kind` changes its shape, not only its
 * colour: "pending" only the centre dot solid; "attention" a badge cut into
 * the top right corner; "error" struck through; "off" every dot faint.
 */
export function tailscaleIcon(opts: TailscaleMarkOptions = {}): string {
  const kind = opts.kind ?? 'ok';
  const solid = (x: number, y: number): boolean =>
    kind === 'off' ? false : kind === 'pending' ? x === 12 && y === 12 : y === 12 || (x === 12 && y === 19);
  const cut = kind === 'attention' ? 'kw-ts-cut-badge' : kind === 'error' ? 'kw-ts-cut-strike' : undefined;
  const dots = [5, 12, 19]
    .flatMap((y) =>
      [5, 12, 19].map((x) => `<circle cx="${x}" cy="${y}" r="2.7" fill-opacity="${solid(x, y) ? 1 : 0.35}" />`),
    )
    .join('');
  const mask = cut
    ? `<mask id="${cut}"><rect width="24" height="24" fill="#fff" />${
        kind === 'attention'
          ? '<circle cx="20" cy="4" r="5.5" fill="#000" />'
          : '<path d="M2.5 2.5l19 19" stroke="#000" stroke-width="5" stroke-linecap="round" />'
      }</mask>`
    : '';
  const badge = kind === 'attention' ? '<circle cx="20" cy="4" r="3.6" fill="currentColor" stroke="none" />' : '';
  const strike =
    kind === 'error'
      ? '<path d="M2.5 2.5l19 19" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none" />'
      : '';
  return `${mask}<g fill="currentColor" stroke="none"${cut ? ` mask="url(#${cut})"` : ''}>${dots}</g>${badge}${strike}`;
}

/** A speaker: with `waves` while it plays, a cross when `muted`. */
export function speakerIcon(opts: SpeakerIconOptions = {}): string {
  const extra = opts.muted
    ? '<path d="m15.5 9.5 5 5M20.5 9.5l-5 5" />'
    : opts.waves
      ? '<path d="M15 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />'
      : '';
  return `<path d="M3.5 9.5h3.5L11.5 5.5v13L7 14.5H3.5z" />${extra}`;
}

/** Fullscreen: corners out, or in while it is on. */
export function fullscreenIcon(opts: FullscreenIconOptions = {}): string {
  return `<path d="${
    opts.on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
  }" />`;
}

const PROMPT = '<path d="m5 7 5 5-5 5M12.5 17H19" />';
const PREVIEW =
  '<circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />';
const DISPLAY = '<rect x="3" y="4" width="18" height="12" rx="1.5" /><path d="M8 20h8M12 16v4" />';
const GAMEPAD =
  '<path d="M7 7h10a5 5 0 0 1 4.6 7l-1 2.4a2.5 2.5 0 0 1-4.3.5L14.5 15h-5l-1.8 1.9a2.5 2.5 0 0 1-4.3-.5l-1-2.4A5 5 0 0 1 7 7z" /><path d="M7.5 10v3M6 11.5h3M16 11h.01M18 12.5h.01" />';
const ERR = '<path d="M12 3.5 2.5 20h19L12 3.5Z" /><path d="M12 10v4.5M12 17.5h0" />';
const POWER = '<path d="M12 3v8" /><path d="M6.3 6.8a8 8 0 1 0 11.4 0" />';

/** The inner markup of every icon, by name. */
export const COMPUTERS_ICONS = {
  mark: '<rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="#000" stroke="#333" /><path d="M9 11l5.5 5L9 21" stroke="#ededed" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round" /><path d="M16.5 21.5H23" stroke="#ededed" stroke-width="2.4" stroke-linecap="round" />',
  sys: '<circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="2.5" /><path d="M18.5 12H21M12 18.5V21M5.5 12H3M12 5.5V3M16.6 16.6l1.8 1.8M7.4 16.6l-1.8 1.8M7.4 7.4 5.6 5.6M16.6 7.4l1.8-1.8" />',
  log: '<path d="M4 5h16M4 10h16M4 15h10M4 20h7" />',
  mem: '<rect x="5" y="5" width="14" height="14" rx="1.5" /><rect x="9" y="9" width="6" height="6" /><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2" /><rect x="10" y="10" width="4" height="4" rx=".5" /><path d="M10 2.5V6M14 2.5V6M10 18v3.5M14 18v3.5M2.5 10H6M2.5 14H6M18 10h3.5M18 14h3.5" />',
  ram: '<rect x="2.5" y="6" width="19" height="10" rx="1.5" /><path d="M6.5 9.5v3M10.5 9.5v3M13.5 9.5v3M17.5 9.5v3M6 16v3M10 16v3M14 16v3M18 16v3" />',
  gpu: '<rect x="2.5" y="5.5" width="19" height="11" rx="1.5" /><circle cx="9" cy="11" r="3" /><path d="M15.5 9v4M18.5 9v4M6 16.5v3h8v-3" />',
  disk: '<ellipse cx="12" cy="5.5" rx="8" ry="3" /><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />',
  pause: '<path d="M9 5v14M15 5v14" />',
  reboot: '<path d="M20 12a8 8 0 1 1-2.34-5.66" /><path d="M20 4v4.5h-4.5" />',
  power: POWER,
  play: '<path d="M7 4.5v15L19.5 12 7 4.5Z" />',
  error: ERR,
  triangle: '<path d="M12 2.5 23 21.5H1Z" fill="currentColor" stroke="none" />',
  display: DISPLAY,
  desktop:
    '<rect x="3" y="7" width="13" height="11" rx="1.5" /><path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4h10A1.5 1.5 0 0 1 21 5.5v8a1.5 1.5 0 0 1-1.5 1.5H16" />',
  wallpaper:
    '<rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="m3.5 17 5-5.5 4 4 2.5-2.5 5.5 5.5" /><circle cx="15.5" cy="9" r="1.5" />',
  prompt: PROMPT,
  docs: '<path d="M12 6.5C10.3 5 7.9 4.5 3.5 4.5v14c4.4 0 6.8.5 8.5 2 1.7-1.5 4.1-2 8.5-2v-14c-4.4 0-6.8.5-8.5 2ZM12 6.5v14" />',
  preview: PREVIEW,
  grid: '<rect x="4" y="4" width="4" height="4" rx="1" /><rect x="10" y="4" width="4" height="4" rx="1" /><rect x="16" y="4" width="4" height="4" rx="1" /><rect x="4" y="10" width="4" height="4" rx="1" /><rect x="10" y="10" width="4" height="4" rx="1" /><rect x="16" y="10" width="4" height="4" rx="1" /><rect x="4" y="16" width="4" height="4" rx="1" /><rect x="10" y="16" width="4" height="4" rx="1" /><rect x="16" y="16" width="4" height="4" rx="1" />',
  plus: '<path d="M12 5v14M5 12h14" />',
  min: '<path d="M6 12h12" />',
  max: '<rect x="5.5" y="5.5" width="13" height="13" rx="1.5" />',
  unmax:
    '<rect x="5" y="8.5" width="10.5" height="10.5" rx="1.5" /><path d="M8.5 8.5V6.5A1.5 1.5 0 0 1 10 5h7.5A1.5 1.5 0 0 1 19 6.5V14a1.5 1.5 0 0 1-1.5 1.5h-2" />',
  tile: tileIcon,
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />',
  chevron: '<path d="m9 6 6 6-6 6" />',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2" /><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" />',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5" />',
  transfer: '<path d="M8 20V4M8 4 4.5 7.5M8 4l3.5 3.5M16 4v16M16 20l-3.5-3.5M16 20l3.5-3.5" />',
  activity: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4" />',
  control:
    '<rect x="2.5" y="4" width="19" height="7" rx="3.5" /><circle cx="17.5" cy="7.5" r="1.25" fill="currentColor" /><rect x="2.5" y="13" width="19" height="7" rx="3.5" /><circle cx="6.5" cy="16.5" r="1.25" fill="currentColor" />',
  net: netIcon,
  tailscale: tailscaleIcon,
  layers: '<path d="M12 3 2.5 8 12 13l9.5-5L12 3Z" /><path d="m2.5 12 9.5 5 9.5-5M2.5 16l9.5 5 9.5-5" />',
  keys: '<rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" />',
  plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0V8ZM12 17v4" />',
  broadcast:
    '<circle cx="12" cy="12" r="2" /><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" />',
  usb: '<path d="M12 21V5M12 5 9.5 8M12 5l2.5 3M12 17l-5-3v-3M12 14l5-3V9" /><circle cx="7" cy="10" r="1.2" /><path d="M16 7h2v2h-2z" />',
  bluetooth: '<path d="m7 7.5 10 9-5 4.5V3l5 4.5-10 9" />',
  speaker: speakerIcon,
  mic: '<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />',
  camera: '<rect x="2.5" y="6.5" width="13" height="11" rx="2" /><path d="m15.5 10.5 6-3.5v10l-6-3.5" />',
  shuffle:
    '<path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8C14.3 16 15.5 17 17.5 17H21M3 17h3.5c1.4 0 2.4-.5 3.2-1.4M14.3 8.4C15.1 7.5 16.1 7 17.5 7H21M18 4l3 3-3 3M18 14l3 3-3 3" />',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7" />',
  external:
    '<path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />',
  search: '<circle cx="11" cy="11" r="7" stroke-width="2.2" /><path d="m20 20-3.5-3.5" stroke-width="2.2" />',
  fullscreen: fullscreenIcon,
  pointer: '<path d="M5 3l5.5 17 2.6-7.4L20.5 10z" /><path d="M13.1 12.6 19 18.5" />',
  trackpad: '<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 15h18M12 15v5" />',
  keyboard:
    '<rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10" />',
  gamepad: GAMEPAD,
  rotate:
    '<rect x="7" y="2.5" width="10" height="16" rx="1.5" transform="rotate(-90 12 12)" /><path d="M3 8a9 9 0 0 1 9-5l-2-1.5M21 16a9 9 0 0 1-9 5l2 1.5" />',
  terminal: PROMPT,
  explore: PREVIEW,
  game: GAMEPAD,
  trash: '<path d="M4 6.5h16M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10 10.5v6M14 10.5v6" />',
  monitor: DISPLAY,
  warning: ERR,
  audio: speakerIcon,
  lock: POWER,
} satisfies ComputersIconRegistry;

/** Render one icon as a complete SVG string, `size` px square (default 16). */
export function icon(name: ComputersIconName, size = 16, opts: Record<string, unknown> = {}): string {
  // The registry's per-name function types are narrowed by name above; here the
  // call is dynamic, so go through the common callable shape.
  const entry = COMPUTERS_ICONS[name] as unknown as string | ((options?: Record<string, unknown>) => string);
  const body = typeof entry === 'function' ? entry(opts) : entry;
  // The unkernel mark is a filled 32-unit tile, not a 24-unit stroke icon.
  if (name === 'mark') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true">${body}</svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
