import { createHash } from 'node:crypto';
import type { PageFacts } from '../page-facts';
import { pagePathKey } from '../path-key';
import { rulesV2, unsortedReason } from '../rules-v2';

/**
 * WHICH PAGES GO INTO THE EVALUATION SET (Page types PT6; owner ruling PT-Q3).
 *
 * One workspace at a time, the same way for the seed (scripts/page-types-eval/sample.ts) and for
 * every new workspace after its first typed crawl (rolling.ts):
 *   - only pages there is something to read on (rules-v2 unsortedReason is null), one per path key;
 *   - at most EVAL_WORKSPACE_CAP pages, so no single site dominates the global set;
 *   - the home page always, then ROUND ROBIN over the folders (a locale keeps its first segment:
 *     /ar/products is its own folder), so every folder — Arabic ones included — is represented
 *     before any folder gets a second page;
 *   - within a folder the order is a hash of seed + path key: the same pages on every run, a
 *     different but equally fair pick for another seed.
 * The site type and the page language are decided from page facts, each with its reason.
 */

export const EVAL_WORKSPACE_CAP = 60;

/** The opaque site key in committed files and labeller input: w-<first 8 hex of sha256(workspace id)>, never the domain. */
export const siteKey = (ws: string): string => `w-${createHash('sha256').update(ws).digest('hex').slice(0, 8)}`;

export const SITE_TYPES = ['shop', 'service', 'saas', 'content', 'undecided'] as const;
export type SiteType = (typeof SITE_TYPES)[number];

export const EVAL_LANGS = ['en', 'ar', 'other'] as const;
export type EvalLang = (typeof EVAL_LANGS)[number];

/** The crawled row's fields sampling reads (a spider native-pages row, or a live-fetched one). */
export interface SamplingRow {
  url: string;
  statusCode?: number | null;
  bodyAudited?: boolean | null;
  finalUrl?: string | null;
  title?: string | null;
  h1?: string | null;
  description?: string | null;
  linkCount?: number | null;
  pageFacts?: PageFacts | null;
}

export interface Sampled<T> {
  row: T;
  pathKey: string;
  /** 'home', or 'folder:<folder>' — why the page is in the set. */
  reason: string;
}

const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/;

/** The folder of a path key: its first segment, with a leading locale kept ('ar/products'); '/' for the root. */
export function folderOf(pathKey: string): string {
  const segs = pathKey.split('#')[0]!.split('/').filter(Boolean);
  if (segs.length === 0) return '/';
  if (LOCALE.test(segs[0]!)) return `${segs[0]}/${segs[1] ?? ''}`;
  return segs[0]!;
}

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿ]/g;
const LATIN = /[A-Za-z]/g;

/** The page's language: the declared one (page facts `lang`), else the script most of its words are in. */
export function pageLang(row: SamplingRow): EvalLang {
  const declared = row.pageFacts?.lang;
  if (typeof declared === 'string' && declared !== '') return declared === 'ar' ? 'ar' : declared === 'en' ? 'en' : 'other';
  const text = [row.title, row.h1, row.pageFacts?.mainText].filter((s) => typeof s === 'string').join(' ');
  const ar = text.match(ARABIC)?.length ?? 0;
  const latin = text.match(LATIN)?.length ?? 0;
  if (ar === 0 && latin === 0) return 'other';
  return ar > latin ? 'ar' : 'en';
}

const order = (seed: string, key: string) => createHash('sha256').update(`${seed}|${key}`).digest('hex');

/** The pages of one workspace that go into the set, home first, then round robin over folders. */
export function samplePages<T extends SamplingRow>(rows: readonly T[], opts: { cap?: number; seed: string }): Array<Sampled<T>> {
  const cap = opts.cap ?? EVAL_WORKSPACE_CAP;
  const byKey = new Map<string, T>();
  for (const r of rows) {
    if (typeof r.url !== 'string' || r.url === '' || unsortedReason(r) !== null) continue;
    const key = pagePathKey(r.url);
    const held = byKey.get(key);
    if (!held || r.url.length < held.url.length || (r.url.length === held.url.length && r.url < held.url)) byKey.set(key, r);
  }
  const folders = new Map<string, string[]>();
  for (const key of byKey.keys()) {
    const f = folderOf(key);
    folders.set(f, [...(folders.get(f) ?? []), key]);
  }
  for (const keys of folders.values()) keys.sort((a, b) => (order(opts.seed, a) < order(opts.seed, b) ? -1 : 1));
  const out: Array<Sampled<T>> = [];
  const home = folders.get('/');
  if (home) {
    out.push({ row: byKey.get(home[0]!)!, pathKey: home[0]!, reason: 'home' });
    folders.delete('/');
  }
  const names = [...folders.keys()].sort();
  for (let round = 0; out.length < cap; round += 1) {
    let took = false;
    for (const f of names) {
      const key = folders.get(f)![round];
      if (key === undefined) continue;
      took = true;
      out.push({ row: byKey.get(key)!, pathKey: key, reason: `folder:${f}` });
      if (out.length >= cap) break;
    }
    if (!took) break;
  }
  return out;
}

/** At least this many pages with Product markup or an Add to cart form make a shop. */
export const SHOP_PRODUCT_PAGES = 3;

/**
 * The site's type, from its pages' facts, with the reason written down. First match wins:
 *   shop     — a shop platform (Shopify, WooCommerce) or ≥ SHOP_PRODUCT_PAGES product pages;
 *   saas     — a pricing page AND a sign-up (a password box or a sign-up address);
 *   content  — at least half the pages are posts or post lists (markup or address);
 *   service  — a Service type, a services section, or contact links in the page's own content;
 *   undecided otherwise — the labellers decide.
 */
export function siteTypeOf(rows: readonly SamplingRow[]): { siteType: SiteType; reason: string } {
  const platform = rows.map((r) => r.pageFacts?.platform).find((p) => p === 'shopify' || p === 'woocommerce');
  if (platform) return { siteType: 'shop', reason: `the platform is ${platform}` };
  const readings = rows.map((r) => ({ r, type: rulesV2({ url: r.url, facts: r.pageFacts ?? null })?.type ?? null }));
  const products = rows.filter((r) => r.pageFacts?.schemaTypes?.includes('Product') || r.pageFacts?.forms?.some((f) => f.cartAdd)).length;
  if (products >= SHOP_PRODUCT_PAGES) return { siteType: 'shop', reason: `${products} pages carry Product markup or an Add to cart form` };
  const pricing = readings.some((x) => x.type === 'pricing');
  const signup = readings.some((x) => x.type === 'signup');
  if (pricing && signup) return { siteType: 'saas', reason: 'a pricing page and a sign-up page' };
  const posts = readings.filter((x) => x.type === 'blog_post' || x.type === 'blog_index').length;
  if (rows.length > 0 && posts * 2 >= rows.length) return { siteType: 'content', reason: `${posts} of ${rows.length} pages are posts or post lists` };
  const service = readings.filter((x) => x.type === 'service').length;
  if (service > 0) return { siteType: 'service', reason: `${service} service pages (Service markup or a services address)` };
  const contactInPage = rows.filter((r) => (r.pageFacts?.contacts?.main.tel ?? 0) + (r.pageFacts?.contacts?.main.whatsapp ?? 0) > 0).length;
  if (contactInPage > 0) return { siteType: 'service', reason: `${contactInPage} pages carry a phone or WhatsApp link in their own content` };
  return { siteType: 'undecided', reason: 'no platform, product, pricing + sign-up, post or service evidence in the sampled pages' };
}
