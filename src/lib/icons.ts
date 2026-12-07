import { ICON_NODES, type IconNode } from './tabler-icons.generated.ts';

export type IconName = keyof typeof ICON_NODES;

const SVG_NS = 'http://www.w3.org/2000/svg';

const SVG_DEFAULT_ATTRS: Record<string, string> = {
  xmlns: SVG_NS,
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

function createElement(node: IconNode): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [key, value] of Object.entries(SVG_DEFAULT_ATTRS)) {
    svg.setAttribute(key, value);
  }
  for (const [tag, attrs] of node) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      child.setAttribute(key, value);
    }
    svg.appendChild(child);
  }
  return svg;
}

export function icon(name: IconName, attrs: Record<string, string> = {}): SVGElement {
  const el = createElement(ICON_NODES[name]);
  el.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function escapeSvgAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function serializeSvgAttrs(attrs: Record<string, unknown>): string {
  return Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${escapeSvgAttr(String(value))}"`)
    .join('');
}

/**
 * SSR-safe counterpart of {@link icon}. The DOM path needs a browser, so
 * server rendering builds the same markup as a string. Keep both paths in
 * sync — hydration compares the emitted HTML byte for byte.
 */
export function iconMarkup(name: IconName, attrs: Record<string, string> = {}): string {
  const all: Record<string, unknown> = { ...SVG_DEFAULT_ATTRS };
  for (const [key, value] of Object.entries(attrs)) all[key] = value;
  all['aria-hidden'] = 'true';
  const children = ICON_NODES[name]
    .map(([tag, childAttrs]) => `<${tag}${serializeSvgAttrs(childAttrs as Record<string, unknown>)}/>`)
    .join('');
  return `<svg${serializeSvgAttrs(all)}>${children}</svg>`;
}

/**
 * Replaces `[data-icon="<name>"]` placeholder elements inside root with the
 * corresponding Tabler SVG. Used for `innerHTML`-based templates.
 */
export function attachIcons(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    if (el.childNodes.length > 0) return;
    const name = (el.getAttribute('data-icon') || '') as IconName;
    if (!(name in ICON_NODES)) return;
    el.appendChild(createElement(ICON_NODES[name]));
  });
}
