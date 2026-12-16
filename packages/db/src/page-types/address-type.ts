import { rulesV2 } from './rules-v2';
import type { PageType } from './types';

/**
 * THE ADDRESS FALLBACK (CVL-388 R-S5-09): the type a visited page's ADDRESS alone says, for a page no crawl
 * has typed yet (no store row, or a Not sorted yet one). Read at read time only and shown as "Estimated from
 * its address"; never written to the store, and never what a gate acts on (store.ts typeIndex, trust.ts
 * trustedType, the type gate and the funnels do not read it).
 *
 * In order, first match wins:
 *   1. rules v2 on the address with no page facts (rules-v2.ts): the root, Shopify's own conventions, a whole
 *      segment that is a keyword (/pricing, /pages/contact, /cart, /checkout, /search, /blog/<x> …). A WEAK
 *      reading (a keyword inside a longer slug) is not taken: the classifier itself does not show one (job.ts).
 *   2. the generic store addresses (GENERIC): /products/*, /collections/*, /blogs/*, /checkouts/*.
 *   3. nothing → null: the page stays Not sorted yet. (Orchestrator decision 2026-10-21; research/jev.md had
 *      "unmatched → other", which would put an Estimated type on a page nothing about it supports.)
 *
 * The path key has no query string (path-key.ts), so `?q=` alone is never seen. No site's own addresses are
 * special-cased. Its SQL twin is public.cvl_page_type_by_url(path_key, shopify) in 0421, and
 * packages/db/tests/page-types-address-type.test.ts holds the two equal.
 */

export interface AddressType {
  type: PageType;
  /** Fact codes for the why line (why.ts). */
  facts: string[];
}

/** One leading language segment, as rules-v2.ts strips it. */
const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/;

function generic(segs: string[], localed: boolean): AddressType | null {
  const [a] = segs;
  const n = segs.length;
  const under = (p: string) => `${localed ? 'address_has' : 'address_under'}:${p}`;
  if (a === 'products' && n >= 2) return { type: 'product', facts: [under('/products/')] };
  if (a === 'collections' && n === 4 && segs[2] === 'products') return { type: 'product', facts: ['address_has:/products/'] };
  if (a === 'collections' && n >= 2) return { type: 'category_listing', facts: [under('/collections/')] };
  if (a === 'blogs' && n >= 2) return { type: 'blog_post', facts: [under('/blogs/')] };
  if (a === 'checkouts') return { type: 'checkout', facts: [n === 1 ? (localed ? 'address_has:/checkouts' : 'address_is:/checkouts') : under('/checkouts/')] };
  return null;
}

/** The type `pathKey` (a cvl_page_path_key key) says by itself on a site that is (or is not) on Shopify; null when none. */
export function addressType(pathKey: string, platform: 'shopify' | null): AddressType | null {
  const r = rulesV2({ url: pathKey, facts: null, platform, checks: null, resources: null });
  if (r && r.strength !== 'weak') return { type: r.type, facts: r.facts };
  let segs = String(pathKey ?? '').split('#')[0]!.split('/').filter(Boolean);
  const localed = segs.length > 0 && LOCALE.test(segs[0]!);
  if (localed) segs = segs.slice(1);
  return generic(segs, localed);
}
