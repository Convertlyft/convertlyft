/**
 * PT17 — SUGGESTED FUNNELS FROM THE SITE'S PAGES, BEFORE THERE ARE VISITS.
 *
 * When the traffic refuses (`composeSuggestions`'s refusals; which ones is `coldStartApplies` in
 * [removed when published: a note that named a real site or a private business detail]
 * will never get there on traffic. The crawl has typed every page (the page type store, PT5/PT7),
 * so the funnel a site of its kind is built around can be proposed from its own pages (owner ruling
 * F-Q1: once traffic clears the floors the measured suggestions replace these, and the two are
 * never shown together):
 *
 *   lead-gen  service pages (or, with none, every visit) → a WhatsApp / phone / email tap, one
 *             funnel per way of getting in touch those pages link to (PT16's method filter); with
 *             no such link known, the site's contact page.
 *   shop      category → product → cart → checkout. On Shopify and WooCommerce the platform's own
 *             addresses; elsewhere the folder the typed pages share and the cart / checkout pages.
 *   SaaS      pricing → sign-up.
 *
 * WHICH PAGES: Confirmed and Estimated types only (PT-Q5: a lone second reading is Estimated, and
 * that is allowed here). Needs-you pages are never used; the ones that could have been (one of
 * their two candidates is a type read here) are counted, for the "N pages not counted" line (F-Q9).
 *
 * WHICH CONTACT LINKS: a method counts when the pages the funnel starts from link to it in their
 * main content or body. A link only in the header, footer, navigation or a floating button counts
 * only when it is the only contact link the site has — no page read has a contact link in its
 * content — because a floating button on every page says nothing about these pages in particular.
 * Contact forms are not read here: the sentence says "the only contact link", never "the only way
 * to get in touch".
 *
 * NO NUMBER. Nothing here was counted from visits: every step's `sessions` is null and the UI says
 * so (UI); the sentences carry no figure. Evidence is `modelled`, shown as estimated.
 *
 * Unlike funnel-suggest.ts this file does hold path strings: the platform conventions (the
 * research's §4 asks for them to live apart from the traffic suggester, as stage-rules.ts does).
 */

import { CONTACT_METHOD_EVENT, CONTACT_METHOD_WORDS, MAX_FUNNEL_NAME, type ContactMethod } from './funnels';
import { SITE_NOUN } from './owner-words';
import type { SuggestDriver, SuggestedFunnel, SuggestedStep } from './funnel-suggest';
import type { PageFacts, Platform } from './page-types/page-facts';
import { pagePathKey } from './page-types/path-key';
import type { PageType, PageTypeStatus } from './page-types/types';
import { spiderCall, type SpiderEnv } from './spider-crawl';

/** One store row as the cold start reads it. */
export interface ColdPage {
  type: PageType | null;
  status: PageTypeStatus;
  /** needs_you only: its two candidate types. */
  candidates: PageType[] | null;
}

export interface ColdStartInput {
  pages: ReadonlyMap<string, ColdPage>;
  /** Page facts by path key, or null when the crawler was not read (not configured, or failed). */
  facts: ReadonlyMap<string, PageFacts> | null;
  platform: Platform | null;
  /** CVL-500 C: the stored site type (confirmed or estimated), for the words; null when there is none. */
  siteType?: string | null;
}

export interface ColdStartResult {
  funnels: SuggestedFunnel[];
  /** Needs-you pages that one of these funnels could have used. */
  notCounted: number;
}

/** At most this many, the same as the traffic suggester. */
const MAX_COLD = 3;

/** Every type the cold start reads; a Needs-you page with one of these as a candidate is counted. */
const READ_TYPES: ReadonlySet<string> = new Set<PageType>([
  'home', 'service', 'contact', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup',
]);

/** The platforms' own addresses (Shopify's and WooCommerce's defaults). */
// productNests (CVL-821, Orch 7 Nov): the platform also serves its product pages under another section (Shopify's
// /collections/x/products/y), so the product step stays "address contains" rather than the /products section.
export const PLATFORM_PATHS: Readonly<Partial<Record<Platform, { category: string; product: string; cart: string; checkout: string; name: string; productNests?: boolean }>>> = {
  shopify: { category: '/collections/', product: '/products/', cart: '/cart', checkout: '/checkouts/', name: 'Shopify', productNests: true },
  woocommerce: { category: '/product-category/', product: '/product/', cart: '/cart', checkout: '/checkout', name: 'WooCommerce' },
};

/** The order a site's ways of getting in touch are offered in, and the page-facts key for each. */
const METHODS: ReadonlyArray<{ method: ContactMethod; key: 'whatsapp' | 'tel' | 'mailto' }> = [
  { method: 'whatsapp', key: 'whatsapp' },
  { method: 'tel', key: 'tel' },
  { method: 'mailto', key: 'mailto' },
];

const usable = (p: ColdPage): boolean => (p.status === 'confirmed' || p.status === 'estimated') && p.type !== null;

/** A step filter must match the raw address the tracker records: plain ASCII, no app route. */
const filterable = (key: string): boolean => /^[\x21-\x7e]+$/.test(key) && !key.includes('#') && key !== '/';

/**
 * The one address filter that stands for a set of pages: the page itself when there is one; else
 * the folder ("/services/") at least half of them sit in, when two or more do. Null otherwise.
 */
export function sharedFilter(keys: readonly string[]): string | null {
  const plain = keys.filter(filterable);
  if (plain.length === 0) return null;
  if (plain.length === 1) return plain[0]!;
  const folders = new Map<string, number>();
  for (const key of plain) {
    const segs = key.split('/').filter(Boolean);
    if (segs.length < 2) continue;
    const folder = `/${segs[0]}/`;
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const best = [...folders.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best && best[1] >= 2 && best[1] * 2 >= plain.length ? best[0] : null;
}

// CVL-821: a page step matches its section (the page or a page under it), as every suggested page step does, unless
// its pages also live under another section (`section` false: "address contains").
const step = (eventKey: string, pathContains: string | null, method: string | null = null, section = true): SuggestedStep => ({
  eventKey, pathContains, ...(pathContains && section ? { pathMatch: 'section' as const } : {}), method, sessions: null,
});

const fit = (name: string): string => (name.length <= MAX_FUNNEL_NAME ? name : `${name.slice(0, MAX_FUNNEL_NAME - 1)}…`);

function funnel(name: string, steps: SuggestedStep[], basis: string, windowDays: number): SuggestedFunnel {
  return { name: fit(name), steps, basis, evidenceClass: 'modelled', windowDays, builtFrom: 'pages' };
}

const tapWords = (m: ContactMethod): { label: string; phrase: string } => {
  const label = `${CONTACT_METHOD_WORDS[m]} tap`;
  const noun = m === 'whatsapp' ? label : label.toLowerCase();
  return { label, phrase: `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}` };
};

const METHOD_LINK: Record<ContactMethod, string> = {
  whatsapp: 'WhatsApp', tel: 'a phone number', mailto: 'an email address', sms: 'a text message', messenger: 'Messenger',
};

/** The ways of getting in touch `sourceKeys` link to, in METHODS order, and whether only the page chrome did. */
function contactMethods(
  sourceKeys: readonly string[],
  facts: ReadonlyMap<string, PageFacts> | null,
): { methods: ContactMethod[]; chromeOnly: boolean } {
  if (!facts) return { methods: [], chromeOnly: false };
  const inContent = (f: PageFacts | undefined, key: 'whatsapp' | 'tel' | 'mailto') =>
    (f?.contacts?.main[key] ?? 0) + (f?.contacts?.body[key] ?? 0) > 0;
  const siteHasContentLink = [...facts.values()].some((f) => METHODS.some((m) => inContent(f, m.key)));
  const fromContent = METHODS.filter((m) => sourceKeys.some((k) => inContent(facts.get(k), m.key)));
  if (fromContent.length > 0 || siteHasContentLink) return { methods: fromContent.map((m) => m.method), chromeOnly: false };
  const fromChrome = METHODS.filter((m) => sourceKeys.some((k) => (facts.get(k)?.contacts?.chrome[m.key] ?? 0) > 0));
  return { methods: fromChrome.map((m) => m.method), chromeOnly: fromChrome.length > 0 };
}

/** "shop" on a shop, "site" or "business" elsewhere (SITE_NOUN); an unknown type is "site". */
const siteNoun = (siteType: string | null | undefined): string =>
  SITE_NOUN[(siteType ?? 'unknown') as keyof typeof SITE_NOUN] ?? SITE_NOUN.unknown;

function shopFunnel(byType: Map<PageType, string[]>, platform: Platform | null, windowDays: number, siteType: string | null): SuggestedFunnel | null {
  const conv = platform ? PLATFORM_PATHS[platform] : undefined;
  const categories = byType.get('category_listing') ?? [];
  const products = byType.get('product') ?? [];
  if (!conv && products.length === 0) return null;
  const pick = (keys: string[], convention: string | undefined) => (conv && convention ? convention : sharedFilter(keys));
  const path = {
    category: categories.length > 0 ? pick(categories, conv?.category) : null,
    product: products.length > 0 ? pick(products, conv?.product) : null,
    cart: conv?.cart ?? sharedFilter(byType.get('cart') ?? []),
    checkout: conv?.checkout ?? sharedFilter(byType.get('checkout') ?? []),
  };
  const shown = [path.category, path.product, path.cart, path.checkout].filter((p): p is string => !!p);
  if (shown.length < 2 || (!path.product && !(path.cart && path.checkout))) return null;
  const basis = conv
    ? `Your ${siteNoun(siteType)} runs on ${conv.name}, so this funnel follows ${conv.name}’s own addresses: ` +
      `${shown.join(', then ')}.`
    : `Built from your ${siteNoun(siteType)}’s own pages: ${shown.join(', then ')}.`;
  const nests = (p: string) => p === path.product && conv?.productNests === true;
  return funnel(`${shown[0]} → ${shown.at(-1)}`, [step('pageview', null), ...shown.map((p) => step('pageview', p, null, !nests(p)))], basis, windowDays);
}

function saasFunnel(byType: Map<PageType, string[]>, windowDays: number): SuggestedFunnel | null {
  const pricing = sharedFilter(byType.get('pricing') ?? []);
  const signup = sharedFilter(byType.get('signup') ?? []);
  if (!pricing || !signup) return null;
  return funnel(
    `${pricing} → ${signup}`,
    [step('pageview', null), step('pageview', pricing), step('pageview', signup)],
    `Your site has a pricing page (${pricing}) and a sign-up page (${signup}), so this funnel follows people from one to the other.`,
    windowDays,
  );
}

function leadFunnels(
  byType: Map<PageType, string[]>,
  facts: ReadonlyMap<string, PageFacts> | null,
  windowDays: number,
): SuggestedFunnel[] {
  const services = byType.get('service') ?? [];
  const section = sharedFilter(services);
  const sourceKeys = services.length > 0 ? services : (byType.get('home') ?? []);
  const start = [step('pageview', null), ...(section ? [step('pageview', section)] : [])];
  const from = section ? section : 'Any page';
  const where = services.length > 0
    ? section ? `Your service pages (under ${section})` : 'Your service pages'
    : 'Your home page';
  const { methods, chromeOnly } = contactMethods(sourceKeys, facts);
  if (methods.length > 0) {
    return methods.map((m) => {
      const words = tapWords(m);
      const linked = chromeOnly
        ? `${where} link to ${METHOD_LINK[m]} from the page’s header, footer or a floating button — the only contact link your pages have`
        : `${where} link to ${METHOD_LINK[m]}`;
      const follows = section ? 'follows people from them to' : 'follows every visit to';
      return funnel(`${from} → ${words.label}`, [...start, step(CONTACT_METHOD_EVENT, null, m)], `${linked}, so this funnel ${follows} ${words.phrase}.`, windowDays);
    });
  }
  const contact = sharedFilter(byType.get('contact') ?? []);
  if (!contact) return [];
  return [
    funnel(
      `${from} → ${contact}`,
      [...start, step('pageview', contact)],
      `Built from ${where.charAt(0).toLowerCase()}${where.slice(1)} and your contact page (${contact}): this funnel ` +
        `${section ? 'follows people from them to' : 'follows every visit to'} the contact page.`,
      windowDays,
    ),
  ];
}

/**
 * The cold-start funnels for one site, from its typed pages and (when read) its page facts.
 * Shop and SaaS funnels first; the lead-gen ones when the site has service pages, or when nothing
 * else could be built. At most three.
 */
export function coldStartSuggestions(
  pages: ReadonlyMap<string, ColdPage>,
  facts: ReadonlyMap<string, PageFacts> | null,
  platform: Platform | null,
  windowDays: number,
  siteType: string | null = null,
): ColdStartResult {
  const byType = new Map<PageType, string[]>();
  let notCounted = 0;
  for (const [key, p] of [...pages.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (usable(p)) byType.set(p.type!, [...(byType.get(p.type!) ?? []), key]);
    else if (p.status === 'needs_you' && (p.candidates ?? []).some((c) => READ_TYPES.has(c))) notCounted += 1;
  }
  const out: SuggestedFunnel[] = [];
  const shop = shopFunnel(byType, platform, windowDays, siteType);
  if (shop) out.push(shop);
  const saas = saasFunnel(byType, windowDays);
  if (saas) out.push(saas);
  if ((byType.get('service')?.length ?? 0) > 0 || out.length === 0) out.push(...leadFunnels(byType, facts, windowDays));
  return { funnels: out.slice(0, MAX_COLD), notCounted };
}

/** The site's platform from the pages that recorded one: the most common, `other` never. */
function sitePlatform(facts: ReadonlyMap<string, PageFacts>): Platform | null {
  const counts = new Map<Platform, number>();
  for (const f of facts.values()) if (f.platform && f.platform !== 'other') counts.set(f.platform, (counts.get(f.platform) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/** One window of the crawler's rows (the cold start never pages through a big crawl; pages past
 *  the first window are read as having no facts), and a slow crawler — headers or body — costs the
 *  Funnels page this long at most. */
export const COLD_FACTS_WINDOW = 1000;
export const COLD_FACTS_TIMEOUT_MS = 8000;

/** Page facts already read, per (workspace, run): a crawl's facts never change, so the Funnels page
 *  asks the crawler once per typed crawl, not on every load. Failed reads are not kept. */
const FACTS_CACHE = new Map<string, Map<string, PageFacts>>();
const FACTS_CACHE_MAX = 200;

/** `work`, or a rejection after `ms` — whichever comes first. */
function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The crawler did not answer in time')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * What the cold start reads: the store's rows (one query), and the page facts of the crawl the
 * store was last typed from (one crawler read, bounded). The store keeps no contact-link counts
 * (its `facts` are why-line codes for the type shown, and say nothing of a service page's WhatsApp
 * link), so the facts come from the crawler. No crawler, or a failed read → facts null.
 */
export async function coldStartInput(
  db: SuggestDriver,
  workspaceId: string,
  opts: { env?: SpiderEnv; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<ColdStartInput> {
  const rows = await db.query<{ path_key: string; type: PageType | null; status: PageTypeStatus; candidates: PageType[] | null; platform_certain: boolean }>(
    `select path_key, type, status, candidates, platform_certain
       from page_types
      where workspace_id = $1 and status in ('confirmed', 'estimated', 'needs_you')`,
    [workspaceId],
  );
  const pages = new Map(rows.map((r) => [r.path_key, { type: r.type, status: r.status, candidates: r.candidates ?? null }]));
  let facts: Map<string, PageFacts> | null = null;
  if (opts.env && rows.length > 0) {
    const run = (
      await db.query<{ run_id: string }>(
        `select run_id from page_type_runs where workspace_id = $1 and status = 'done'
          order by finished_at desc nulls last limit 1`,
        [workspaceId],
      )
    )[0]?.run_id;
    const cacheKey = `${workspaceId}|${run}`;
    if (run && FACTS_CACHE.has(cacheKey)) {
      facts = FACTS_CACHE.get(cacheKey)!;
    } else if (run) {
      const ms = opts.timeoutMs ?? COLD_FACTS_TIMEOUT_MS;
      try {
        // spiderCall's own timer stops once the headers arrive; `bounded` covers the body too.
        const answer = await bounded(
          spiderCall<{ rows?: Array<{ url?: unknown; pageFacts?: PageFacts | null }> }>(
            opts.env,
            `/api/crawl/native-pages?runId=${encodeURIComponent(run)}&limit=${COLD_FACTS_WINDOW}&offset=0`,
            { workspaceId, fetchImpl: opts.fetchImpl, timeoutMs: ms },
          ),
          ms,
        );
        facts = new Map();
        for (const r of Array.isArray(answer.rows) ? answer.rows : []) {
          if (typeof r.url === 'string' && r.pageFacts) facts.set(pagePathKey(r.url), r.pageFacts);
        }
        if (FACTS_CACHE.size >= FACTS_CACHE_MAX) FACTS_CACHE.delete(FACTS_CACHE.keys().next().value!);
        FACTS_CACHE.set(cacheKey, facts);
      } catch {
        facts = null;
      }
    }
  }
  // Rules v2 has platform conventions for Shopify only, so a platform-certain row is a Shopify page.
  const platform = (facts ? sitePlatform(facts) : null) ?? (rows.some((r) => r.platform_certain) ? 'shopify' : null);
  const [typed] = await db.query<{ type: string | null }>(
    `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`,
    [workspaceId],
  );
  return { pages, facts, platform, siteType: typed?.type ?? null };
}
