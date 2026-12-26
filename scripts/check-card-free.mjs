#!/usr/bin/env node
// Card-free UI guardrail: card-style surfaces must stay flat rows/sections.
// They may not declare a positive border-radius, a box-shadow, or a full
// four-sided border shorthand. Hairlines (border-bottom/top/left/right) are
// allowed, as are `border: 0` / `border: none`.
//
// Scans every CSS file under `src/`, every Svelte `<style>` block under `src/`
// and the root `index.html`. Supports `--root <dir>` for test fixtures.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'tests', '.git', '.wrangler', 'coverage']);

// Non-"card"-named surface roots that were flattened with the card surfaces.
const FLAT_SURFACE_TOKENS = new Set([
  'settings-section',
  'settings-user',
  'settings-category-list',
  'timeline-promo',
  'nav-promo',
  'nav-app-promo',
  'explore-trending-tags',
  'download-hero',
  'post-composer',
  'reply-composer',
  'composer-quoted-post',
  'mail-message',
  'ssr-post',
  'ssr-profile-header',
  'fx-box',
  'post-link-preview-skeleton',
  'post-poll',
  'poll-option',
  'users-header',
  'users-body',
  'alerts-backfill',
  'ads-table',
  'aboutus-value',
  'aboutus-cta',
  'analytics-stat',
  'analytics-chart',
  'docs-list-item',
  'translate-pane',
  'legal-content',
]);

function collectFiles(dir, files) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectFiles(join(dir, entry.name), files);
      continue;
    }
    const name = entry.name;
    if (name.includes('.generated.')) continue;
    if (name.endsWith('.css') || name.endsWith('.svelte')) files.push(join(dir, name));
  }
}

function collectScanTargets(root) {
  const files = [];
  collectFiles(join(root, 'src'), files);
  const html = join(root, 'index.html');
  if (existsSync(html)) files.push(html);
  files.sort();
  return files;
}

function blankComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

// `@media (forced-colors: active)` rules are OS high-contrast accessibility
// overrides (system Canvas/CanvasText borders), not design chrome.
function maskForcedColors(css) {
  const pattern = /@media\s*\([^)]*forced-colors[^)]*\)\s*\{/gi;
  let result = css;
  for (const match of css.matchAll(pattern)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    let depth = 1;
    let i = open + 1;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    const start = match.index ?? 0;
    const span = css.slice(start, i).replace(/[^\n]/g, ' ');
    result = result.slice(0, start) + span + result.slice(i);
  }
  return result;
}

function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function splitTopLevel(input, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function stripPseudoAndAttributes(compound) {
  let result = '';
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i];
    if (ch === '[') {
      let depth = 1;
      i++;
      while (i < compound.length && depth > 0) {
        if (compound[i] === '[') depth++;
        else if (compound[i] === ']') depth--;
        i++;
      }
      i--;
      continue;
    }
    if (ch === ':') {
      // Drop `::pseudo-element` or `:pseudo-class`, including balanced args.
      if (compound[i + 1] === ':') i++;
      i++;
      while (i < compound.length && /[A-Za-z0-9_-]/.test(compound[i])) i++;
      if (compound[i] === '(') {
        let depth = 1;
        i++;
        while (i < compound.length && depth > 0) {
          if (compound[i] === '(') depth++;
          else if (compound[i] === ')') depth--;
          i++;
        }
      }
      i--;
      continue;
    }
    result += ch;
  }
  return result;
}

function subjectCompound(selector) {
  let depth = 0;
  let lastStart = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
      let next = i + 1;
      while (next < selector.length && /[\s>+~]/.test(selector[next])) next++;
      if (next < selector.length) lastStart = next;
    }
  }
  return selector.slice(lastStart).trim();
}

function normalizeCardToken(token) {
  let t = token;
  const modifier = t.indexOf('--');
  if (modifier > 0) t = t.slice(0, modifier);
  if (t.includes('__')) t = t.slice(t.lastIndexOf('__') + 2);
  return t;
}

function isCardToken(token) {
  const t = normalizeCardToken(token);
  if (!t) return false;
  if (/(?:^|-)card$/.test(t)) return true;
  return FLAT_SURFACE_TOKENS.has(t);
}

function parseDeclarations(block) {
  const declarations = [];
  for (const raw of splitTopLevel(block, ';')) {
    const colon = raw.indexOf(':');
    if (colon === -1) continue;
    const property = raw.slice(0, colon).trim().toLowerCase();
    if (!property || property.startsWith('--')) continue;
    let value = raw.slice(colon + 1).trim();
    if (!value) continue;
    value = value.replace(/\s*!important\s*$/i, '').trim();
    declarations.push({ property, value, raw: raw.trim() });
  }
  return declarations;
}

function isZeroRadiusValue(value) {
  const trimmed = value.trim();
  if (/^none$/i.test(trimmed)) return true;
  const tokens = trimmed.split(/[\s/]+/).filter(Boolean);
  if (tokens.length === 0) return false;
  for (const token of tokens) {
    if (/^var\(--radius-none\)$/i.test(token)) continue;
    if (/^-?0+(?:\.0+)?(?:px|%|rem|em|vh|vw|vmin|vmax|pt|ch)?$/i.test(token)) continue;
    return false;
  }
  return true;
}

function checkDeclaration(declaration) {
  const { property, value } = declaration;
  if (property === 'border-radius') {
    if (!isZeroRadiusValue(value)) return { kind: 'border-radius', message: 'border-radius must be 0' };
    return null;
  }
  if (property === 'box-shadow') {
    if (!/^none$/i.test(value.trim())) return { kind: 'box-shadow', message: 'box-shadow must be none' };
    return null;
  }
  if (property === 'border') {
    const first = value.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (first === '0' || first === '0px' || first === 'none') return null;
    return { kind: 'border', message: 'full border must be 0/none (use a hairline)' };
  }
  return null;
}

function scanBlock(source, css, sourceOffset, baseLine, label, violations) {
  const cleaned = maskForcedColors(blankComments(css));
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of cleaned.matchAll(rulePattern)) {
    const selectorText = match[1];
    const declarations = parseDeclarations(match[2]);
    if (declarations.length === 0) continue;
    const matchIndex = match.index ?? 0;
    const selectorStart = matchIndex + (selectorText.length - selectorText.trimStart().length);
    const line = baseLine - 1 + lineNumberAt(source.slice(sourceOffset), selectorStart);
    for (const selector of splitTopLevel(selectorText, ',')) {
      const trimmedSelector = selector.trim();
      if (!trimmedSelector) continue;
      const compound = stripPseudoAndAttributes(subjectCompound(trimmedSelector));
      const tokens = [...compound.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      if (tokens.length === 0) continue;
      const cardTokens = tokens.filter(isCardToken);
      if (cardTokens.length === 0) continue;
      for (const declaration of declarations) {
        const issue = checkDeclaration(declaration);
        if (!issue) continue;
        violations.push({
          file: label,
          line,
          selector: trimmedSelector,
          kind: issue.kind,
          message: issue.message,
          declaration: declaration.raw,
        });
      }
    }
  }
}

function scanSourceFile(root, absolute, violations, counters) {
  const relativePath = relative(root, absolute).replaceAll('\\', '/');
  const source = readFileSync(absolute, 'utf8');
  if (absolute.endsWith('.css')) {
    counters.scanned++;
    scanBlock(source, source, 0, 1, relativePath, violations);
    return;
  }
  if (absolute.endsWith('.html')) {
    counters.scanned++;
    const stylePattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    for (const match of source.matchAll(stylePattern)) {
      const content = match[1] ?? '';
      const start = (match.index ?? 0) + match[0].indexOf(content);
      const baseLine = lineNumberAt(source, start);
      scanBlock(source, content, start, baseLine, relativePath, violations);
    }
    return;
  }
  if (absolute.endsWith('.svelte')) {
    counters.scanned++;
    const stylePattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    for (const match of source.matchAll(stylePattern)) {
      const content = match[1] ?? '';
      const start = (match.index ?? 0) + match[0].indexOf(content);
      const baseLine = lineNumberAt(source, start);
      scanBlock(source, content, start, baseLine, relativePath, violations);
    }
  }
}

export function runCardFreeCheck(options = {}) {
  const root = options.root ?? DEFAULT_ROOT;
  const files = collectScanTargets(root);
  const violations = [];
  const counters = { scanned: 0 };
  for (const file of files) scanSourceFile(root, file, violations, counters);
  return { scanned: counters.scanned, violations, root };
}

function main(argv) {
  let root = DEFAULT_ROOT;
  const rootIndex = argv.indexOf('--root');
  if (rootIndex !== -1 && argv[rootIndex + 1]) root = argv[rootIndex + 1];
  const result = runCardFreeCheck({ root });
  if (result.violations.length > 0) {
    console.error(`Card-free UI check failed (${result.violations.length} violations):`);
    for (const v of result.violations) {
      console.error(`${v.file}:${v.line}  ${v.selector} — ${v.message} (rule: ${v.declaration})`);
    }
    return 1;
  }
  console.log(`card-free UI check passed (${result.scanned} files scanned)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
