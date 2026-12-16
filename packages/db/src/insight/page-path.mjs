// CVL-500 B: what a page is from its address, the part the SEO server needs too (Site audit's set-aside pages,
// apps/web/src/dashboard/seo/set-aside.js). Plain JS so the server's plain-ESM graph loads it; page-intent.ts
// re-exports it unchanged. Moved from page-intent.ts, not copied.

/** One leading language segment: `ar`, `en-us`, `zh-hans`. */
export const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/i;

/** The path's segments, lowercased, with the query, a trailing slash and one
 *  leading language segment removed. Accepts a path or an absolute URL. */
export function pathSegments(pathOrUrl) {
  let path = String(pathOrUrl ?? '');
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    // keep it as given
  }
  path = path.split(/[?#]/)[0] ?? '';
  let segs = path.toLowerCase().split('/').filter(Boolean);
  if (segs.length > 0 && LOCALE.test(segs[0])) segs = segs.slice(1);
  return segs;
}

const CONFIRMATION = new Set(['thank-you', 'thanks', 'order-received', 'order-confirmation', 'booking-confirmed']);

/** A page people land on when they have finished: thank-you, order received,
 *  order or booking confirmed, a checkout's success page. Any depth, because
 *  checkouts put it under their own path (`/checkouts/c/123/thank-you`). */
export function isConfirmationPath(pathOrUrl) {
  const segs = pathSegments(pathOrUrl);
  if (segs.some((s) => CONFIRMATION.has(s))) return true;
  return segs.some((s, i) => s === 'checkout' && segs[i + 1] === 'success');
}

const DELIBERATE_FIRST = new Set(['cart', 'checkout', 'checkouts', 'account', 'search']);

/**
 * A page whose crawl "problems" are usually there on purpose: the cart, a
 * checkout (`/checkouts/` too), an account page, a thank-you page, and the
 * site's search results (which platforms mark noindex on purpose).
 * @returns the kind, for the sentence, or null
 */
export function deliberateKind(pathOrUrl) {
  const segs = pathSegments(pathOrUrl);
  const first = segs[0];
  if (first && DELIBERATE_FIRST.has(first)) return first === 'checkouts' ? 'checkout' : first;
  if (isConfirmationPath(pathOrUrl)) return 'thank-you';
  return null;
}
