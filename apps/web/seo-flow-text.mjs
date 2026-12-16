// SEO room rebuild (PRD 2026-10-07) — shared text helpers for the flow engine.
// Pure: no I/O. Used by seo-flow-keywords / -competitors / -opportunities / -brief.

const STOP = new Set(
  'a an and are as at be by for from how i in is it of on or our the to we what when where which who why with you your near me best top'.split(' '),
);

/** Lowercase, strip punctuation, collapse spaces. */
export function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Meaningful tokens of a phrase (stop words dropped). */
export function tokens(s) {
  return norm(s).split(' ').filter((t) => t.length > 1 && !STOP.has(t));
}

/** S3b: grammar only — "near me", "best" and the like change what a searcher wants, so they stay. */
const VARIANT_STOP = new Set('a an and of in for to on at the with'.split(' '));
const singular = (t) => (t.length > 3 ? t.replace(/ies$/, 'y').replace(/(?<!s)s$/, '') : t);

/**
 * S3b (2026-10-15): one key for the ways one search is written — word order, plurals, repeated
 * words and grammar aside: "gold bracelets for women", "bracelet for women gold" and
 * "gold women s bracelets" are one search; "earrings earring" is "earring". The owner sees one row.
 */
export function variantKey(s) {
  return [...new Set(norm(s).split(' ').filter((t) => t.length > 1 && !VARIANT_STOP.has(t)).map(singular))].sort().join(' ');
}

/** Share of `a`'s tokens found in `b`'s token set (0..1). */
export function overlap(a, bSet) {
  const ta = tokens(a);
  if (ta.length === 0) return 0;
  let hit = 0;
  for (const t of ta) if (bSet.has(t) || bSet.has(t.replace(/s$/, ''))) hit++;
  return hit / ta.length;
}

/** Token set for a page: title, h1, headings and URL path words. */
export function pageTokenSet(page) {
  const parts = [page?.title, page?.h1, ...(page?.headings ?? []), pathWords(page?.url)];
  const set = new Set();
  for (const p of parts) for (const t of tokens(p)) { set.add(t); set.add(t.replace(/s$/, '')); }
  return set;
}

/** CVL-463: a word's stem for the strict mapping rule: -ies, -es after ch/sh/ss/x/z, and a plain -s, on both sides. */
export const stem = (t) => (t.length > 3 ? t.replace(/ies$/, 'y').replace(/(ch|sh|ss|x|z)es$/, '$1').replace(/(?<!s)s$/, '') : t);

/** CVL-463: a page's words for the strict rule only: each word's stem, and each two adjacent words joined ("crazy egg" holds crazyegg). */
export function strictPageSet(page) {
  const set = new Set();
  for (const part of [page?.title, page?.h1, ...(page?.headings ?? []), pathWords(page?.url)]) {
    const words = norm(part).split(' ').filter(Boolean);
    words.forEach((w, i) => { set.add(stem(w)); if (i > 0) set.add(stem(words[i - 1] + w)); });
  }
  return set;
}

export function pathWords(url) {
  try {
    return decodeURIComponent(new URL(url).pathname).replace(/[/._-]+/g, ' ');
  } catch {
    return String(url ?? '').replace(/[/._-]+/g, ' ');
  }
}

// ponytail: page type is read from the URL path only (Shopify-style paths).
// A store whose shop pages live at other paths (e.g. /rings) is not detected.
const SHOP_PATH = /\/(collections|products|category|categories|product-category|shop)\//i;
const ARTICLE_PATH = /\/(blogs?|news|articles?)\//i;

/** True when `candidate` is a shop page (collection/product/category) and `current` a blog/article page. */
export function shopBeatsArticle(candidate, current) {
  return SHOP_PATH.test(pathOf(candidate)) && ARTICLE_PATH.test(pathOf(current));
}

function pathOf(url) {
  try {
    return `${new URL(url).pathname}/`;
  } catch {
    return `${String(url ?? '')}/`;
  }
}

/** Registrable-ish host: lowercase, no `www.`. */
export function hostOf(urlOrDomain) {
  const s = String(urlOrDomain ?? '').trim().toLowerCase();
  if (!s) return '';
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.replace(/^www\./, '');
  } catch {
    return s.replace(/^www\./, '').split('/')[0];
  }
}

/** True when the keyword names one of the brand terms. */
export function isBrand(keyword, brandTerms) {
  const k = ` ${norm(keyword)} `;
  return (brandTerms ?? []).some((b) => {
    const n = norm(b);
    return n.length > 1 && (k.includes(` ${n} `) || k.replace(/ /g, '').includes(n.replace(/ /g, '')));
  });
}

/** `volume` is a number or null. 0 from a provider means "no data" too (PRD: never show 0). */
export function vol(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
