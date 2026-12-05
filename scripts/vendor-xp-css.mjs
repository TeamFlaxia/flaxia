// Vendor xp.css (MIT) into a /computers-scoped stylesheet.
import { readFileSync, writeFileSync } from 'node:fs';

const css = readFileSync(new URL('../node_modules/xp.css/dist/XP.css', import.meta.url), 'utf8').replace(
  '/*# sourceMappingURL=XP.css.map */',
  '',
);
writeFileSync(
  new URL('../src/lib/computers/xp.css', import.meta.url),
  '/* Generated from xp.css/dist/XP.css (MIT, Adam Hammad / Jordan Scales).\n' +
    '   Scoped to /computers so the rest of Flaxia keeps its design system.\n' +
    '   Regenerate: node scripts/vendor-xp-css.mjs */\n' +
    '@scope (.computers-page) {\n' +
    css +
    '\n}\n',
);
