// CVL-621 — THE SITE BEHIND A RESULT, NEVER GOOGLE'S REDIRECT.
//
// Google now answers some organic results through its own redirect, https://google.com/goto?url=<token>, and the
// vendor (DataForSEO /serp/google/organic/*) passes that through as the item's `url`, with `domain` google.com. On
// 2026-10-30 "google analytics alternative" (US) came back with all 8 organic rows that way. The token is opaque
// (protobuf 08 01 12 <len> and ~93 signed bytes, not the address), so the site is read from the item's other
// fields: its url when it is not a redirect, about_this_result.url, its domain when that is not Google's, then the
// host its breadcrumb shows. A row none of those name is UNRESOLVED (url and domain null): kept in its place, never
// counted as google.com, never crawled, never a rival, never this site. Every reader of a vendor organic item goes
// through serpItemSite().

const WRAPPER = /^https?:\/\/(?:www\.)?google\.[a-z.]{2,12}\/(?:goto|url)(?:[/?#]|$)/i;
const GOOGLE_HOST = /(^|\.)google\.[a-z.]{2,12}$/i;

/** A Google redirect, not an address of the site that ranks. */
export const isGoogleWrapper = (url) => typeof url === 'string' && WRAPPER.test(url);

/** `https://x/…` → its bare host, or null for anything that is not a web address (or is Google's own). */
function hostOf(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || isGoogleWrapper(url)) return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    return host && host.includes('.') && !GOOGLE_HOST.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** The breadcrumb's address part: "https://www.hotjar.com › blog › heatmaps" → https://www.hotjar.com. */
function breadcrumbUrl(crumb) {
  if (typeof crumb !== 'string') return null;
  const first = crumb.split(/\s+›\s+|\s+>\s+/)[0].trim();
  return /^https?:\/\/[^\s/]+/i.test(first) ? first : null;
}

/**
 * The site and address one vendor organic item stands for: `{ url, domain, unresolved }`. `url` is null when only
 * the site is known (a breadcrumb names the host, not the page); both are null, and `unresolved` true, when nothing
 * names it. A result that really is on a Google site (support.google.com) keeps it: only the redirect is refused.
 */
export function serpItemSite(item) {
  const direct = typeof item?.url === 'string' && !isGoogleWrapper(item.url) ? item.url : null;
  if (direct) {
    let domain = null;
    try { domain = new URL(direct).hostname.toLowerCase().replace(/^www\./, '') || null; } catch { domain = null; }
    return { url: direct, domain: domain ?? (String(item.domain ?? '').toLowerCase().replace(/^www\./, '') || null), unresolved: false };
  }
  const about = item?.about_this_result?.url;
  if (hostOf(about)) return { url: about, domain: hostOf(about), unresolved: false };
  // The vendor's own domain, when it named the site and not Google's redirect host.
  const named = typeof item?.domain === 'string' && item.domain ? hostOf(`https://${item.domain}`) : null;
  if (named) return { url: null, domain: named, unresolved: false };
  const crumb = breadcrumbUrl(item?.breadcrumb);
  if (hostOf(crumb)) return { url: null, domain: hostOf(crumb), unresolved: false };
  return { url: null, domain: null, unresolved: true };
}

/** serpItemSite() as the three fields a stored or answered row carries: url, domain, and `unresolved` only when set. */
export function siteFields(item) {
  const site = serpItemSite(item);
  return { url: site.url, domain: site.domain, ...(site.unresolved ? { unresolved: true } : {}) };
}

/**
 * CVL-788: the organic rows of one vendor results page, in rank order: the site behind each (serpItemSite), its title,
 * snippet and breadcrumb. The breadcrumb is for a brief to build a page address from (seo-brief-serp.mjs); never stored.
 */
export function serpOrganic(items) {
  return (items ?? []).filter((i) => i?.type === 'organic').sort((a, b) => a.rank_group - b.rank_group).map((i) => ({
    position: i.rank_group, ...serpItemSite(i),
    title: typeof i.title === 'string' ? i.title : null,
    // Blind eval 2026-10-13: the snippet each rival shows, for anyone writing a meta description.
    description: typeof i.description === 'string' ? i.description : null,
    breadcrumb: typeof i.breadcrumb === 'string' ? i.breadcrumb : null,
  }));
}

/** The "People also ask" questions of one vendor results page. */
export const serpQuestions = (items) => (items ?? []).filter((i) => i?.type === 'people_also_ask').flatMap((i) => (i.items ?? []).map((q) => q.title)).filter(Boolean);
