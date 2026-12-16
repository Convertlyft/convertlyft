/**
 * What the crawler says about one page — the `pageFacts` field on each row of the spider's
 * `/api/crawl/native-pages` answer (column `spider.pages.page_facts`, cvl migration 0310).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * `PAGE_FACTS_VERSION = 1`): PT3 writes the first five keys, PT4 the optional rest. A crawl from
 * before PT3 carries `pageFacts: null`, and a PT3-only crawl carries none of the optional keys, so
 * every reader here treats each optional key as possibly absent — absent is "not recorded", never
 * "none".
 */
export type Platform = 'shopify' | 'woocommerce' | 'wordpress' | 'wix' | 'squarespace' | 'webflow' | 'other';

/** Links of one kind, counted per region of the page. */
export interface ContactCounts {
  tel: number;
  whatsapp: number;
  mailto: number;
}

export interface PageFacts {
  /** CVL-444 S34 — the crawler's page-type tree's settled answer (CVL's vocabulary), when it is sure and proven. */
  bitsType?: { type: string; purity: number };
  v: 1;
  /** schema.org types on the page (JSON-LD top level and @graph, microdata, RDFa), in page order. */
  schemaTypes: string[];
  ogType: string | null;
  /** null when the row is not an HTML document. */
  platform: Platform | null;
  /** Only from schema.org Product markup; never from page text. */
  product: { name: string | null; sku: string | null; price: string | number | null; currency: string | null } | null;
  // ── PT4 ──
  forms?: Array<{ actionHost: string | null; method: string; inputs: string[]; cartAdd: boolean; siteSearch?: boolean }>;
  /** Closed codes, e.g. add_to_cart, buy_now, book_now. */
  ctas?: string[];
  /** The same codes for buttons in chrome (header, footer, nav, aside, floating bars): site-wide, not the page's own. */
  ctasChrome?: string[];
  /** Closed codes, e.g. calendly, fresha, simplybook, setmore. */
  widgets?: string[];
  /** main = inside the page's main content; chrome = header, footer, nav, aside or a floating button. */
  contacts?: { main: ContactCounts; body: ContactCounts; chrome: ContactCounts };
  mainText?: string;
  mainHash?: string;
  lang?: string | null;
}
