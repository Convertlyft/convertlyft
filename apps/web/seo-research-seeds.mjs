// SEO wave 3 (B) — several seed words in one Keyword research press, and the
// price of that press. ONE module, imported by the room (the "about $X" on the
// button and in the confirm) and by the SEO service (the figure `paidPrelude`
// is given), so the owner is refused against the number they read.
//
// No imports on purpose: the browser bundle loads this file as it is.

/** open-seo's ceiling: up to five seeds, one per line. */
export const MAX_SEEDS = 5;

/** The longest seed the service accepts (research-keywords' own rule). */
export const MAX_SEED_CHARS = 120;

/** The pinned Labs rate research has always been quoted at: per lookup, and per row. */
export const LOOKUP_USD = 0.012;
export const ROW_USD = 0.00012;

/**
 * The seeds a box holds: one per line (commas split too), trimmed, lower-cased,
 * de-duplicated, in order. Over-long words are dropped rather than cut, so a
 * pasted paragraph is never bought as a keyword.
 */
export function parseSeeds(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/[\n,]/)) {
    const seed = raw.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!seed || seed.length > MAX_SEED_CHARS || out.includes(seed)) continue;
    out.push(seed);
  }
  return out;
}

/**
 * How many paid lookups one press makes. "Category ideas" takes every seed in
 * ONE request (the provider's keyword list); the other two modes take one seed
 * per request, so a press of three seeds is three lookups.
 */
export function lookupsFor(mode, seeds) {
  const n = Math.max(1, Number(seeds) || 1);
  return (mode ?? 'ideas') === 'ideas' ? 1 : n;
}

/** The whole press's price before it is pressed: lookups x (per lookup + per row x rows asked). */
export function seedsEstimate(mode, seeds, limit) {
  return lookupsFor(mode, seeds) * (LOOKUP_USD + ROW_USD * Number(limit || 100));
}

/** How a several-seed pull is named in the list of research held. */
export function seedsLabel(seeds) {
  return seeds.join(', ');
}

/**
 * The result page a research row may buy: open-seo's SERP panel opens at two
 * pages of results, so ours does too — top 20, desktop, one search, priced by
 * the rank check's own per-page rate (rank-cost.js `pinnedPerCheck(1, 20)`).
 */
export const RESEARCH_SERP_DEPTH = 20;
export const RESEARCH_SERP_DEVICE = 'desktop';
