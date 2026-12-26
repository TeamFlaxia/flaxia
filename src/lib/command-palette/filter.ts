/**
 * Command-palette matching, modelled on cmdk's contract (items carry a
 * searchable text plus optional keyword aliases; filtering ranks by match
 * quality) as a small pure module the palette component can unit-test
 * without a DOM.
 */

export interface PaletteMatchable {
  /** Primary searchable text (rendered title). */
  text: string;
  /** Extra aliases (other locale, synonyms) that also match. */
  keywords?: string[];
}

/**
 * Score a query against one text. Higher is better; 0 means no match.
 * Ranking: exact prefix > word prefix > substring > scattered subsequence.
 * Matching is case-insensitive and ignores surrounding whitespace.
 */
export function scoreMatch(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.trim().toLowerCase();
  if (!t) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const words = t.split(/\s+/);
  if (words.some((word) => word.startsWith(q))) return 60;
  if (t.includes(q)) return 40;
  // Subsequence: every query char appears in order.
  let qi = 0;
  for (const ch of t) {
    if (ch === q[qi]) qi += 1;
    if (qi >= q.length) return 10;
  }
  return 0;
}

/** Best score of a query against an item's text and keyword aliases. */
export function itemScore(query: string, item: PaletteMatchable): number {
  let best = scoreMatch(query, item.text);
  for (const keyword of item.keywords ?? []) {
    best = Math.max(best, scoreMatch(query, keyword));
  }
  return best;
}

/**
 * Filter items by query, best score first. Ties keep the original order
 * (Array.prototype.sort is stable), and an empty query returns the input
 * order unchanged — the palette shows everything unfiltered.
 */
export function filterPaletteItems<T extends PaletteMatchable>(items: T[], query: string): T[] {
  if (!query.trim()) return [...items];
  return items
    .map((item) => ({ item, score: itemScore(query, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
