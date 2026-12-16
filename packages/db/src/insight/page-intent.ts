/**
 * WHAT A PAGE IS FOR, FROM ITS PATH (touch-ups #6, 2026-10-11).
 *
 * Two questions, answered from the URL alone and never from a model:
 *
 *   - Is this a page the owner keeps out of search, or that people are meant
 *     to finish on? A cart, a checkout, an account page, a thank-you page and
 *     a search results page carry crawl "problems" on purpose, and leaving a
 *     thank-you page or a privacy policy is the visit ending as it should.
 *   - Is it a page people read and then leave — a contact page, an article?
 *
 * LOCALE-AWARE. A site with `/ar/search` or `/fr-ca/thank-you` has the same
 * page under a language prefix, so one leading `xx` / `xx-yy` segment is
 * stripped before matching. Every rule here is generic across sites: no
 * per-workspace list, no platform switch beyond the paths platforms share.
 *
 * The answers are an estimate ("estimated: our page classifier") — a path can
 * lie — so callers say so wherever they act on one.
 */

// CVL-500 B: the address rules the SEO server reads too (Site audit's set-aside) live in plain JS beside this file,
// so the server's plain-ESM graph can load them; they are re-exported here unchanged.
import { LOCALE, deliberateKind, isConfirmationPath, pathSegments } from './page-path.mjs';

export { deliberateKind, isConfirmationPath, pathSegments };

/** The segments that name a page's kind: the first one, and the one after a
 *  generic container (`/pages/contact`, `/policies/refund-policy`). */
function leads(segs: string[]): string[] {
  const out = segs.slice(0, 1);
  if (segs.length > 1 && ['pages', 'page', 'info', 'legal', 'policies'].includes(segs[0]!)) out.push(segs[1]!);
  return out;
}

/** A legal page's own segment, exactly (`/privacy-tips` is a blog post). */
const LEGAL = new Set([
  'privacy', 'privacy-policy', 'terms', 'terms-of-service', 'terms-and-conditions', 'refund', 'refund-policy',
  'shipping-policy', 'cookie', 'cookies', 'cookie-policy', 'legal', 'policies',
  'legal-notice', 'terms-of-use', 'privacy-notice', 'return-policy', 'returns-policy', 'imprint',
]);

/** Privacy, terms, legal, policies, refund, shipping policy and cookie pages:
 *  the first segment, or the one after `/pages/`. */
export function isLegalPath(pathOrUrl: string | null | undefined): boolean {
  return leads(pathSegments(pathOrUrl)).some((s) => LEGAL.has(s));
}

/** The page's language prefix (`ar` for `/ar/...`, `fr` for `/fr-ca/...`), or null. */
export function pathLocale(pathOrUrl: string | null | undefined): string | null {
  let path = String(pathOrUrl ?? '');
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    // keep it as given
  }
  const first = path.split(/[?#]/)[0]!.toLowerCase().split('/').filter(Boolean)[0];
  return first && LOCALE.test(first) ? first.slice(0, 2) : null;
}

/** Whether `path` contains the funnel step filter `f` on a segment boundary.
 *  A filter under two characters, or "/", matches everything and counts for nothing. */
export function matchesFunnelEnd(path: string, f: string): boolean {
  const filter = String(f ?? '').trim().toLowerCase().replace(/\/+$/, '');
  if (filter.length < 2) return false;
  const lower = String(path ?? '').toLowerCase().split(/[?#]/)[0]!;
  for (let at = lower.indexOf(filter); at !== -1; at = lower.indexOf(filter, at + 1)) {
    const before = at === 0 || filter.startsWith('/') || lower[at - 1] === '/';
    const end = at + filter.length;
    const after = end === lower.length || lower[end] === '/';
    if (before && after) return true;
  }
  return false;
}

/** A contact page: `/contact`, `/contact-us`, `/pages/contact`, `/get-in-touch`. */
export function isContactPath(pathOrUrl: string | null | undefined): boolean {
  return leads(pathSegments(pathOrUrl)).some((s) => s === 'contact' || s === 'contact-us' || s === 'get-in-touch');
}

const ARTICLE_FIRST = new Set(['blog', 'blogs', 'news', 'article', 'articles', 'post', 'posts']);

/** An article: a page under a blog or news section (`/blogs/news/a-post`). */
export function isArticlePath(pathOrUrl: string | null | undefined): boolean {
  const segs = pathSegments(pathOrUrl);
  return segs.length >= 2 && ARTICLE_FIRST.has(segs[0]!);
}

/** Why leaving a page is expected, or why it ranks lower, or null. */
export type ExitIntent =
  | { kind: 'expected'; why: 'funnel end' | 'confirmation' | 'legal' }
  | { kind: 'reading'; why: 'contact' | 'article' };

/**
 * Whether people leaving `path` is the visit ending as it should.
 * `funnelEnds` are the path filters of each owner funnel's LAST step, matched
 * the way a funnel step matches a page (the path contains it).
 */
export function exitIntent(path: string, funnelEnds: readonly string[] = []): ExitIntent | null {
  if (funnelEnds.some((f) => matchesFunnelEnd(path, f))) return { kind: 'expected', why: 'funnel end' };
  if (isConfirmationPath(path)) return { kind: 'expected', why: 'confirmation' };
  if (isLegalPath(path)) return { kind: 'expected', why: 'legal' };
  if (isContactPath(path)) return { kind: 'reading', why: 'contact' };
  if (isArticlePath(path)) return { kind: 'reading', why: 'article' };
  return null;
}
