/**
 * PREVIEW AND STAGING HOSTS (docs/design/errors-room-2026-09-25.md §9.4 rule 2, Q10; Task 5).
 *
 * An error thrown on a preview is the owner (or their builder) testing, not a customer. Ingest stores
 * it as 'own:' || fingerprint (Ruling R1), so it never creates or counts an issue. It does NOT flip
 * `is_internal`: a preview host keeps an event out of issues, and changes no analytics number.
 *
 * The rule, in order (fix round 1, controller ruling a):
 *  0. No site address → nothing is classified at all. Without the site's own hosts there is no "other"
 * [removed when published: a note that named a real site or a private business detail]
 *  1. A Shopify theme preview (`preview_theme_id` in the page address) is a preview, even on the
 *     site's own host — that is the only place one appears. (Our tag's `scrubUrl` keeps only its
 *     allow-listed query parameters, so this fires for other senders' page addresses, not the tag's.)
 *  2. The site's own hosts (`siteHostsFor()`: the apex and its www), exactly → never a preview — so a
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *  5. Anything else is a preview — but ONLY while the saved address is demonstrably the live site
 *     (`opts.siteLive`: its hosts had page loads, not the owner's own, in the last 7 days; final
 *     review, item 5). A saved address can be wrong (one workspace in prod has one), and then "any
 * [removed when published: a note that named a real site or a private business detail]
 *     Without that evidence (the default) nothing reaches this rule. The dot boundary holds:
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Pure and exported so live ingest (`prepareErrorEvent`), the backfill and the fix verdict ask the same
 * question: `isPreviewHost(url, ctx.siteHosts, { siteLive: ctx.siteLive })` — `errorContextFor`
 * (error-ingest.ts) computes both, once a minute.
 */
import { hostOf } from './error-owner';

const PREVIEW_PLATFORMS = ['myshopify.com', 'lovable.app', 'lovableproject.com', 'vercel.app', 'netlify.app'];

const onDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

export function isPreviewHost(
  pageUrl: string | null | undefined,
  siteHosts: readonly string[] | null | undefined,
  opts: { siteLive?: boolean } = {},
): boolean {
  if (!siteHosts || siteHosts.length === 0) return false;
  const host = hostOf(pageUrl);
  if (!host) return false;
  if (new URL((pageUrl as string).trim()).searchParams.has('preview_theme_id')) return true;
  if (siteHosts.includes(host)) return false;
  if (PREVIEW_PLATFORMS.some((platform) => onDomain(host, platform))) return true;
  if (opts.siteLive !== true) return false; // rule 5 needs the evidence
  const apex = siteHosts[0]!.replace(/^www\./, '');
  return !onDomain(host, apex);
}
