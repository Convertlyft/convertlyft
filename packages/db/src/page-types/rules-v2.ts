import type { PageFacts, Platform } from './page-facts';
import { pagePathKey } from './path-key';
import type { NotSortedReason, PageType } from './types';

/**
 * RULES V2 (research PAGE-CLASSIFY-DEMO §2, plus the epic's additions; cvl-pt-work ARCHITECTURE H0).
 *
 * Free, deterministic, and run on every crawled page. Ordered, first match wins:
 *   1. the root address                                  → home                 strong
 *   2. Shopify's own address conventions (Shopify only)  → cart, checkout, search, …  platform
 *   3. the page's schema.org types                       → product, …           strong
 *   4. a cart-add form / a password box / a booking widget → product / signup / booking  strong
 *   5. words of the address (decoded, English and Arabic, one locale segment stripped)
 *                                                        → pricing, …           strong when a whole
 *                                                          segment is the word, weak when the word
 *                                                          is one part of a longer slug
 *   6. a tel or WhatsApp link in the MAIN content        → contact              weak
 *   7. nothing                                           → null (no reading)
 *
 * Each reading carries FACT CODES — page facts only, for the why line (why.ts). A `platform`
 * reading is what 0311 calls platform_certain. Every optional page fact may be absent (a crawl from
 * before PT3, or PT3 without PT4): a rule whose fact is not recorded does not fire, and without page
 * facts at all the platform is read off the resources (cdn.shopify.com) and the schema types off the
 * two booleans the crawler always stored.
 */

export type Strength = 'platform' | 'strong' | 'weak';

export interface RulesReading {
  type: PageType;
  strength: Strength;
  facts: string[];
}

export interface RulesInput {
  url: string;
  facts?: PageFacts | null;
  /** The site's platform when the page's own facts do not say (another page of the same crawl did). */
  platform?: Platform | null;
  /** The crawler's stored checks; read for has_product_schema / has_article_schema without facts. */
  checks?: Record<string, unknown> | null;
  /** The crawler's stored resources (`{url,type}` or bare URLs). */
  resources?: unknown[] | null;
}

/** One leading language segment: ar, en, en-us, zh-hans (insight/page-intent.ts uses the same). */
const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/;

/** The keyword table: every word that names a type in an address. Lower case, decoded. */
export const URL_KEYWORDS: ReadonlyArray<{ type: PageType; words: readonly string[] }> = [
  { type: 'pricing', words: ['pricing', 'plans', 'fees', 'الأسعار', 'أسعار', 'رسوم'] },
  { type: 'signup', words: ['signup', 'sign-up', 'start', 'register', 'تسجيل'] },
  { type: 'contact', words: ['contact', 'contact-us', 'اتصل', 'اتصل-بنا', 'تواصل', 'تواصل-معنا'] },
  { type: 'about', words: ['about', 'about-us', 'team', 'من-نحن'] },
  { type: 'booking', words: ['book', 'booking', 'appointment', 'حجز', 'موعد'] },
  { type: 'legal', words: ['terms', 'privacy', 'policy', 'refund', 'dpa', 'subprocessors', 'sub-processors', 'cookies', 'الشروط', 'الخصوصية'] },
  { type: 'blog_index', words: ['blog'] },
  { type: 'service', words: ['services', 'خدمات', 'الخدمات'] },
  { type: 'cart', words: ['cart'] },
  { type: 'checkout', words: ['checkout'] },
  { type: 'thank_you', words: ['thank-you', 'thanks'] },
];

/**
 * Words that name a type only as a WHOLE segment, never as one part of a longer slug, and only as the FIRST segment
 * (after a language prefix): /search, /ar/search and /search/x are the site's search results; /blog/seo-search-tips,
 * /research and a deep path that merely ends in /search (a Shopify web-pixel sandbox, …/sandbox/legacy/search) are
 * not (CVL-388 R-S5-08; the frozen eval snapshot caught the last one).
 */
export const EXACT_WORDS: ReadonlyArray<{ type: PageType; words: readonly string[] }> = [
  { type: 'search', words: ['search'] },
];

const WORD_TYPE = new Map<string, PageType>(URL_KEYWORDS.flatMap((k) => k.words.map((w) => [w, k.type] as const)));
const EXACT_TYPE = new Map<string, PageType>(EXACT_WORDS.flatMap((k) => k.words.map((w) => [w, k.type] as const)));

/** A first segment that names a section: anything under it is that type (/blog/x is a post). */
const SECTIONS: Record<string, PageType> = { blog: 'blog_post', services: 'service', 'خدمات': 'service', 'الخدمات': 'service' };

export const SCHEMA_TYPES: Readonly<Record<string, PageType>> = {
  Product: 'product',
  CollectionPage: 'category_listing',
  OfferCatalog: 'category_listing',
  ItemList: 'category_listing',
  ContactPage: 'contact',
  AboutPage: 'about',
  Blog: 'blog_index',
  BlogPosting: 'blog_post',
  Article: 'blog_post',
  NewsArticle: 'blog_post',
  Service: 'service',
};

/** Booking and scheduling embeds (the crawler's widget codes, PT4). */
export const BOOKING_WIDGETS: readonly string[] = ['calendly', 'fresha', 'simplybook', 'setmore', 'acuity'];

function platformOf(input: RulesInput): Platform | null {
  if (input.facts?.platform) return input.facts.platform;
  if (input.platform) return input.platform;
  const urls = (input.resources ?? []).map((r) => (typeof r === 'string' ? r : String((r as { url?: unknown })?.url ?? '')));
  return urls.some((u) => /^https?:\/\/cdn\.shopify\.com\//i.test(u)) ? 'shopify' : null;
}

function schemaTypesOf(input: RulesInput): string[] {
  if (input.facts) return input.facts.schemaTypes ?? [];
  const c = input.checks ?? {};
  return [...(c.has_product_schema === true ? ['Product'] : []), ...(c.has_article_schema === true ? ['Article'] : [])];
}

/** What a product page shows: a price (from its markup) and an Add to cart form. */
function productFacts(facts: PageFacts | null | undefined): string[] {
  const out: string[] = [];
  const price = facts?.product?.price;
  if (price !== null && price !== undefined && price !== '') out.push('has_price');
  if (facts?.forms?.some((f) => f.cartAdd)) out.push('has_add_to_cart');
  return out;
}

const hit = (type: PageType, strength: Strength, facts: string[]): RulesReading => ({ type, strength, facts });

function shopify(segs: string[], localed: boolean): RulesReading | null {
  const [a, b] = segs;
  const n = segs.length;
  const under = (p: string) => `${localed ? 'address_has' : 'address_under'}:${p}`;
  const platform = (type: PageType, code: string) => hit(type, 'platform', [code, 'on_shopify']);
  if (n === 1 && a === 'cart') return platform('cart', localed ? 'address_has:/cart' : 'address_is:/cart');
  if (n === 1 && a === 'thank_you') return platform('thank_you', localed ? 'address_has:/thank_you' : 'address_is:/thank_you');
  if (n === 1 && a === 'search') return platform('search', localed ? 'address_has:/search' : 'address_is:/search');
  const checkouts = segs.indexOf('checkouts');
  if (checkouts >= 0) {
    return segs[n - 1] === 'thank_you'
      ? platform('thank_you', checkouts === 0 && !localed ? 'address_under:/checkouts/' : 'address_has:/checkouts/')
      : platform('checkout', checkouts === 0 && !localed ? 'address_under:/checkouts/' : 'address_has:/checkouts/');
  }
  if (a === 'products' && n === 2) return platform('product', under('/products/'));
  if (a === 'collections' && n === 4 && segs[2] === 'products') return platform('product', 'address_has:/products/');
  if (a === 'collections' && n === 1) return platform('category_listing', localed ? 'address_has:/collections' : 'address_is:/collections');
  if (a === 'collections' && n === 2) return platform('category_listing', under('/collections/'));
  if (a === 'blogs' && n === 2) return platform('blog_index', under('/blogs/'));
  if (a === 'blogs' && n === 3) return platform('blog_post', under('/blogs/'));
  if (a === 'policies' && n === 2 && b) return platform('legal', under('/policies/'));
  return null;
}

/** A whole segment that is a keyword (or an exact-only word). */
function exactWord(seg: string | undefined): PageType | null {
  return seg ? WORD_TYPE.get(seg) ?? EXACT_TYPE.get(seg) ?? null : null;
}

/** A keyword that is one hyphen-separated part of a longer segment; the keyword itself. */
function partialWord(seg: string | undefined): string | null {
  if (!seg) return null;
  const padded = `-${seg.replace(/_/g, '-')}-`;
  for (const k of URL_KEYWORDS) for (const w of k.words) if (padded.includes(`-${w}-`)) return w;
  return null;
}

function keywords(segs: string[], localed: boolean): RulesReading | null {
  if (segs.length === 0) return null;
  const first = segs[0]!;
  const last = segs[segs.length - 1]!;
  const normal = (s: string) => s.replace(/_/g, '-');
  // The last segment names the page (/contact/thanks is a thank-you page) …
  // An EXACT word names the page only as the first segment, so the last one counts for it only when it is the first.
  const lastType = WORD_TYPE.get(normal(last)) ?? (segs.length === 1 ? EXACT_TYPE.get(normal(last)) ?? null : null);
  if (lastType) return hit(lastType, 'strong', [`address_word:${normal(last)}`]);
  // … then a section it sits in (/blog/how-to-book is a post, /services/x a service) …
  if (segs.length > 1 && SECTIONS[first]) {
    return hit(SECTIONS[first]!, 'strong', [`${localed ? 'address_has' : 'address_under'}:/${first}/`]);
  }
  const firstType = exactWord(normal(first));
  if (firstType) return hit(firstType, 'strong', [`address_word:${normal(first)}`]);
  // … and only then a word inside a longer slug, which is weak.
  for (const seg of [last, first]) {
    const word = partialWord(seg);
    if (word) return hit(WORD_TYPE.get(word)!, 'weak', [`address_word:${word}`]);
  }
  return null;
}

/** Rules v2 on one page. Null when no rule fired. */
export function rulesV2(input: RulesInput): RulesReading | null {
  const key = pagePathKey(input.url).split('#')[0]!;
  let segs = key.split('/').filter(Boolean);
  const localed = segs.length > 0 && LOCALE.test(segs[0]!);
  if (localed) segs = segs.slice(1);
  const facts = input.facts ?? null;

  // 1. Home.
  if (segs.length === 0) return hit('home', 'strong', ['address_is_home']);

  // 2. Platform conventions.
  if (platformOf(input) === 'shopify') {
    const r = shopify(segs, localed);
    if (r) return r.type === 'product' ? { ...r, facts: [...r.facts, ...productFacts(facts)] } : r;
  }

  // 3. schema.org types, the first one that names a type.
  for (const t of schemaTypesOf(input)) {
    const type = SCHEMA_TYPES[t];
    if (type) return hit(type, 'strong', [`schema:${t}`, ...(type === 'product' ? productFacts(facts).filter((f) => f === 'has_price') : [])]);
  }

  // 4. Forms and widgets.
  if (facts?.forms?.some((f) => f.cartAdd)) return hit('product', 'strong', ['has_add_to_cart']);
  if (facts?.forms?.some((f) => f.inputs.includes('password'))) return hit('signup', 'strong', ['has_password_field']);
  if (facts?.widgets?.some((w) => BOOKING_WIDGETS.includes(w))) return hit('booking', 'strong', ['has_booking_widget']);

  // 5. Words of the address.
  const word = keywords(segs, localed);
  if (word) return word;

  // 6. A phone or WhatsApp link in the main content (only when the crawler recorded where links are).
  const main = facts?.contacts?.main;
  if (main && (main.whatsapp > 0 || main.tel > 0)) {
    return hit('contact', 'weak', [...(main.whatsapp > 0 ? ['whatsapp_in_page'] : []), ...(main.tel > 0 ? ['phone_in_page'] : [])]);
  }

  // 7. Nothing.
  return null;
}

/** The fields of a crawled row that say whether there is a page to type at all. */
export interface CrawledRow {
  url: string;
  statusCode?: number | null;
  bodyAudited?: boolean | null;
  finalUrl?: string | null;
}

const LOGIN = /(?:^|\/)(?:login|log-in|signin|sign-in|wp-login\.php)(?:\/|$)/;

/**
 * Why a crawled row is never typed, or null when it is a page to type: a 401/403, a redirect to a
 * login, or no answer at all → not_reachable; any other non-2xx, or a 2xx that is not an HTML
 * document → no_content.
 */
export function unsortedReason(row: CrawledRow): Extract<NotSortedReason, 'not_reachable' | 'no_content'> | null {
  const code = row.statusCode;
  if (code === null || code === undefined || code === 0) return 'not_reachable';
  if (code === 401 || code === 403) return 'not_reachable';
  if (code >= 300 && code < 400 && row.finalUrl && LOGIN.test(pagePathKey(row.finalUrl))) return 'not_reachable';
  if (code < 200 || code >= 300) return 'no_content';
  if (row.bodyAudited === false) return 'no_content';
  return null;
}
