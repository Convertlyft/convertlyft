// P6 (SEO wave 2) — the three lists behind the backlink counts: which sites
// link to this one, the links themselves, and which of its pages they point
// at. open-seo's Backlinks tabs, bought ONCE on the owner's press and stored,
// so every later read, tab switch and page is ours and free.
//
// The request shape is open-seo's (src/server/lib/dataforseo/backlinks.ts,
// buildCommonPayload) on the same three live endpoints. Each list is the 100
// most important rows; the price is the uniform Backlinks rate in
// seo-authority-prices.mjs. The readers keep only the fields the room shows,
// and only http(s) addresses — third-party text, escaped at render.
//
// SEO wave 3 (unit A, backlink depth): the rows also keep the rank and spam
// score the same paid reply already carries (nothing extra is bought for
// them), and a fourth kind, 'history', is the monthly new-vs-lost series off
// open-seo's `fetchBacklinksHistory` (same endpoint, same request shape),
// bought on its own press and priced in seo-authority-prices.mjs.
import { normaliseDomain } from './seo-client.mjs';
import { BACKLINK_HISTORY_DAYS, BACKLINK_LIST_ROWS } from './seo-authority-prices.mjs';

export const BACKLINK_LIST_PATHS = Object.freeze({
  domains: '/backlinks/referring_domains/live',
  backlinks: '/backlinks/backlinks/live',
  pages: '/backlinks/domain_pages_summary/live',
  history: '/backlinks/history/live',
});
export const BACKLINK_LIST_KINDS = Object.freeze(Object.keys(BACKLINK_LIST_PATHS));

/** Anchor text kept per link: a label, not a page. */
export const ANCHOR_CHARS = 200;

const ORDER = { domains: ['rank,desc'], backlinks: ['rank,desc'], pages: ['backlinks,desc'] };

const LIST_KIND_ERROR = 'list must be domains, backlinks, pages or history';
const isoDay = (d) => d.toISOString().slice(0, 10);

/** The one task a list press posts. Throws on a kind we do not buy. */
export function backlinkListRequest(kind, target, now = new Date()) {
  const path = BACKLINK_LIST_PATHS[kind];
  if (!path) throw new Error(LIST_KIND_ERROR);
  if (kind === 'history') {
    // The BACKLINK_HISTORY_DAYS days up to yesterday (UTC): the window the
    // press's price is reserved for. The endpoint has no subdomain switch.
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const from = new Date(to.getTime() - (BACKLINK_HISTORY_DAYS - 1) * 86_400_000);
    return {
      path,
      payload: [{ target: normaliseDomain(target), date_from: isoDay(from), date_to: isoDay(to), rank_scale: 'one_hundred' }],
    };
  }
  return {
    path,
    payload: [
      {
        target: normaliseDomain(target),
        include_subdomains: true,
        include_indirect_links: true,
        exclude_internal_backlinks: true,
        backlinks_status_type: 'live',
        rank_scale: 'one_hundred',
        limit: BACKLINK_LIST_ROWS,
        order_by: ORDER[kind],
        ...(kind === 'backlinks' ? { mode: 'as_is' } : {}),
      },
    ],
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const day = (v) => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? ''));
  return m ? m[1] : null;
};
const web = (v) => {
  try {
    const u = new URL(String(v ?? ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};
const text = (v, max) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s === '' ? null : s.slice(0, max);
};

const ROW = {
  domains: (it) => ({
    domain: normaliseDomain(it?.domain ?? ''),
    backlinks: num(it?.backlinks),
    pages: num(it?.referring_pages),
    rank: num(it?.rank),
    firstSeen: day(it?.first_seen),
    spam: num(it?.backlinks_spam_score),
  }),
  backlinks: (it) => ({
    from: web(it?.url_from),
    fromDomain: it?.domain_from ? normaliseDomain(it.domain_from) : null,
    to: web(it?.url_to),
    anchor: text(it?.anchor, ANCHOR_CHARS),
    follows: typeof it?.dofollow === 'boolean' ? it.dofollow : null,
    firstSeen: day(it?.first_seen),
    rank: num(it?.domain_from_rank ?? it?.rank),
    spam: num(it?.backlink_spam_score),
    broken: it?.is_broken === true,
  }),
  pages: (it) => ({
    page: web(it?.page ?? it?.url),
    backlinks: num(it?.backlinks),
    sites: num(it?.referring_domains),
    broken: num(it?.broken_backlinks),
    rank: num(it?.rank),
    spam: num(it?.backlinks_spam_score),
  }),
  // One month. The vendor ships both the misspelled and the corrected key.
  history: (it) => ({
    month: day(it?.date),
    newSites: num(it?.new_referring_domains ?? it?.new_reffering_domains),
    lostSites: num(it?.lost_referring_domains ?? it?.lost_reffering_domains),
    newLinks: num(it?.new_backlinks),
    lostLinks: num(it?.lost_backlinks),
  }),
};
const KEY = { domains: 'domain', backlinks: 'from', pages: 'page', history: 'month' };

/**
 * The stored list from a posted envelope: `{ rows, total }`. The rows sit one
 * level down, in `result[0].items`; `total` is the data source's own count of
 * everything it holds, so the screen can say "the 100 most important of 231".
 */
export function readBacklinkList(kind, results) {
  const read = ROW[kind];
  if (!read) throw new Error(LIST_KIND_ERROR);
  const blocks = Array.isArray(results) ? results : [];
  const rows = blocks
    .flatMap((r) => (Array.isArray(r?.items) ? r.items : []))
    .map(read)
    .filter((r) => r[KEY[kind]]);
  if (kind === 'history') rows.sort((a, b) => a.month.localeCompare(b.month));
  return { rows: rows.slice(0, kind === 'history' ? BACKLINK_HISTORY_DAYS : BACKLINK_LIST_ROWS), total: num(blocks[0]?.total_count) };
}
