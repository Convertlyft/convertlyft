import { vendorUrl } from './vendor-endpoints.ts';
import { InvalidPropertyRefError, type GoogleApiRequest } from './google-transport.ts';

/**
 * Search Console sitemaps (webmasters v3 `sitemaps` resource) — the pure
 * parts: request builders, the property guard, the state the room shows, and
 * the manual inspection link. Owner decision Q48/Q49 (2026-10-14).
 *
 * WHAT THIS IS NOT. Google has no API that indexes a page, and none that
 * "requests indexing" for an ordinary page: the Indexing API only works for
 * JobPosting and BroadcastEvent pages, and `submit-url-for-indexing` stays
 * banned in this codebase. Submitting a sitemap tells Google where the list
 * of pages is; Google reads it on its own schedule. So the states here are
 * exactly what the sitemaps resource reports — Submitted (lastSubmitted),
 * Read by Google (lastDownloaded), Processed (isPending false, with its
 * warning and error counts) — and Google's own per-type `indexed` count is
 * dropped: Google deprecated it and it reads 0 on live properties (measured
 * 2026-10-14), so showing it would be a number that says nothing true.
 *
 * SCOPE. List and get need `webmasters.readonly`; submit (PUT) needs the full
 * `webmasters` scope. The submit route checks the connection's granted
 * scopes before it calls Google.
 */

export const GSC_SCOPE_WRITE = 'https://www.googleapis.com/auth/webmasters';

function assertProperty(siteUrl: string): void {
  if (!/^sc-domain:[^/\s]+$/.test(siteUrl) && !/^https?:\/\/[^\s]+$/.test(siteUrl)) {
    throw new InvalidPropertyRefError(`GSC siteUrl must be sc-domain:<domain> or an http(s) URL: ${siteUrl}`);
  }
}

/** A sitemap URL Google would accept for this property: an absolute http(s)
 *  URL, no credentials, on the domain (or a subdomain) of a domain property,
 *  or starting with a URL-prefix property's prefix. */
export function feedpathUnderProperty(siteUrl: string, feedpath: string): boolean {
  let u: URL;
  try {
    u = new URL(feedpath);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  if (siteUrl.startsWith('sc-domain:')) {
    const domain = siteUrl.slice('sc-domain:'.length).toLowerCase();
    const host = u.hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  return u.href.startsWith(siteUrl);
}

/** `/sitemap.xml` at the property's root. A domain property has no scheme or
 *  host of its own, so the site's own origin is used when it lies on the
 *  domain, and `https://<domain>` otherwise. */
export function defaultSitemapUrl(siteUrl: string, siteOrigin?: string | null): string {
  if (siteUrl.startsWith('sc-domain:')) {
    const domain = siteUrl.slice('sc-domain:'.length);
    if (siteOrigin && feedpathUnderProperty(siteUrl, siteOrigin)) {
      return `${new URL(siteOrigin).origin}/sitemap.xml`;
    }
    return `https://${domain}/sitemap.xml`;
  }
  return new URL('sitemap.xml', siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`).href;
}

const base = (siteUrl: string): string => vendorUrl('gsc', `/sites/${encodeURIComponent(siteUrl)}/sitemaps`);

export function sitemapsListRequest(siteUrl: string): GoogleApiRequest {
  assertProperty(siteUrl);
  return { method: 'GET', url: base(siteUrl) };
}

export function sitemapGetRequest(siteUrl: string, feedpath: string): GoogleApiRequest {
  assertProperty(siteUrl);
  if (!feedpathUnderProperty(siteUrl, feedpath)) {
    throw new InvalidPropertyRefError('sitemap URL is not on this Search Console property');
  }
  return { method: 'GET', url: `${base(siteUrl)}/${encodeURIComponent(feedpath)}` };
}

/** sitemaps.submit — a PUT with no body; Google answers 204. */
export function sitemapSubmitRequest(siteUrl: string, feedpath: string): GoogleApiRequest {
  return { ...sitemapGetRequest(siteUrl, feedpath), method: 'PUT' };
}

export type SitemapStage = 'submitted' | 'read' | 'processed';

export interface SitemapState {
  path: string;
  type: string | null;
  isIndex: boolean;
  stage: SitemapStage;
  submittedAt: string | null;
  readAt: string | null;
  pending: boolean;
  warnings: number | null;
  errors: number | null;
  /** Per content type, the count Google says the sitemap lists. */
  contents: Array<{ type: string; submitted: number | null }>;
}

const count = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const isoOrNull = (v: unknown): string | null =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null;

/**
 * One sitemap as the room says it. Read by Google means Google downloaded
 * it (lastDownloaded); Processed means it is downloaded and no longer
 * pending, so its warning and error counts are Google's answer. A
 * resubmission newer than the last download is Submitted again until
 * Google reads it.
 */
export function sitemapState(raw: Record<string, unknown>): SitemapState {
  const submittedAt = isoOrNull(raw.lastSubmitted);
  const readAt = isoOrNull(raw.lastDownloaded);
  const pending = raw.isPending === true;
  let stage: SitemapStage = 'submitted';
  if (readAt && !(submittedAt && Date.parse(submittedAt) > Date.parse(readAt))) {
    stage = pending ? 'read' : 'processed';
  }
  const contents = Array.isArray(raw.contents) ? (raw.contents as Array<Record<string, unknown>>) : [];
  return {
    path: String(raw.path ?? ''),
    type: typeof raw.type === 'string' ? raw.type : null,
    isIndex: raw.isSitemapsIndex === true,
    stage,
    submittedAt,
    readAt,
    pending,
    warnings: readAt ? count(raw.warnings) : null,
    errors: readAt ? count(raw.errors) : null,
    contents: contents.map((c) => ({ type: String(c.type ?? ''), submitted: count(c.submitted) })),
  };
}

/** true / false from the connection's granted scopes; null when unknown. */
export function hasSitemapWriteScope(scopes: string[] | null): boolean | null {
  if (!scopes) return null;
  return scopes.includes(GSC_SCOPE_WRITE);
}

/**
 * The URL Inspection tool in Search Console for one page — where a person
 * presses "Request indexing" themselves. Google offers no API for that
 * press, by design, so the room links to it and says it is manual.
 */
export function inspectLink(siteUrl: string, pageUrl: string): string {
  return `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(siteUrl)}&id=${encodeURIComponent(pageUrl)}`;
}
