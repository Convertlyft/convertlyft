import type { PageFacts } from './page-facts';

/**
 * TOP PRODUCTS AND TOP CATEGORY PAGES (Page types epic, slice PT12; cvl-pt-work ARCHITECTURE D and
 * H1). The two things the list needs that the store did not hold:
 *
 *   identityOf       what a product page says it sells — name, SKU, price, currency — read ONLY from
 *                    its schema.org Product markup (pageFacts.product). Never from the title, the
 *                    text or any reading of the page's type (owner ruling F-Q3). The page-types job
 *                    writes it on the store row (page_types.identity, 0320).
 *   productGroupKey  which addresses are ONE product or category: Shopify's nested
 *                    /collections/<c>/products/<p> is /products/<p>, and a locale's copy (/ar/…) is the
 *                    page it translates. (A ?variant= is already the same path key.) The locale stays
 *                    its own page in the store (path-key.ts) and is listed under its product with its
 *                    own figures; only the ranking adds them up.
 *
 * Which pages are ranked at all is trust.ts trustedType, in SQL beside the read
 * (apps/web/page-types-sql.mjs TOP_PRODUCTS_SQL). Its group key is `groupKeySql` there, held equal to
 * productGroupKey by apps/web/tests/top-products-sql.test.ts.
 */

export interface ProductIdentity {
  name: string | null;
  sku: string | null;
  /** As the markup writes it ("55950", "450.50"); formatted where it is shown. */
  price: string | null;
  currency: string | null;
}

/** The longest name or SKU kept: a page's markup is the site's to write. */
const MAX = 300;

const said = (x: unknown): string | null => {
  if (typeof x === 'number' && Number.isFinite(x)) return String(x);
  if (typeof x !== 'string') return null;
  const t = x.trim().slice(0, MAX);
  return t === '' ? null : t;
};

/** The page's own Product markup, or null when it has none (or none of it says anything). */
export function identityOf(facts: PageFacts | null | undefined): ProductIdentity | null {
  const p = facts?.product;
  if (!p) return null;
  const id = { name: said(p.name), sku: said(p.sku), price: said(p.price), currency: said(p.currency) };
  return id.name || id.sku || id.price ? id : null;
}

/**
 * The languages a first address segment may name to be a locale's copy: PT9's ISO 639-1 list
 * (owner-rules.ts LOCALE_LANGUAGES, on pt/9-owner-corrections), the same words in the same order, with
 * an optional region or script ("en-gb", "zh-hans", "pt_br"). A two-letter folder that is not one of
 * them (/go/, /us/) is its own page. Kept here until PT9 lands on this branch's base; then one import.
 * apps/web/page-types-sql.mjs keeps the same list for its SQL twin; top-products-sql.test.ts holds them equal.
 */
export const LOCALE_LANGUAGES: readonly string[] = [
  'ar', 'en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'ru', 'tr', 'fa', 'ur', 'hi', 'bn', 'he', 'zh', 'ja', 'ko', 'id', 'ms',
  'th', 'vi', 'tl', 'sv', 'no', 'nb', 'da', 'fi', 'pl', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'uk', 'sr', 'hr', 'sl', 'lt',
  'lv', 'et', 'ca', 'ta', 'ml', 'te', 'sw',
];
/** A first segment that is a locale, with a page after it. */
const LOCALE_PREFIX = new RegExp(`^/(?:${LOCALE_LANGUAGES.join('|')})(?:[-_](?:[a-z]{2}|[a-z]{4}))?(/.+)$`);
/** Shopify's product inside a collection. */
const NESTED_PRODUCT = /^\/collections\/[^/]+(\/products\/[^/]+)$/;

/** The address a product or category is ranked under. A hash-router key is its own page. */
export function productGroupKey(pathKey: string): string {
  if (pathKey.includes('#')) return pathKey;
  return pathKey.replace(LOCALE_PREFIX, '$1').replace(NESTED_PRODUCT, '$1');
}
