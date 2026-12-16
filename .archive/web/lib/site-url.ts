/**
 * The one normalizer for an owner-typed site address. Extracted from
 * POST /api/workspaces (CVL-66 / S2) when CVL-80 / T5 added the PATCH that
 * lets an owner set it AFTER onboarding: two copies of this function would
 * let the create path and the edit path disagree about what a site address
 * is, and the screenshot cron reads whichever one wrote last.
 *
 * Behaviour is unchanged from the create route's original, except for the
 * address classes it now refuses (CVL-25 security batch, H1): loopback,
 * private, link-local, CGNAT and unique-local literals in every spelling. The
 * screenshot cron fetches whatever this function writes down, from a host that
 * holds the estate's database and service-role credentials, and hands the
 * render back to the workspace that named the address. See lib/ssrf-guard —
 * this is only the write-time half; the cron resolves and re-judges every hop.
 */
import { isBlockedHostname } from './ssrf-guard';

/** Normalize an owner-typed site address, or null when it isn't a web URL. */
export function normalizeSiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;
  // A bare host ("almahome.example") is what people type — assume https.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (isBlockedHostname(url.hostname)) return null;
  if (!url.hostname.includes('.')) return null;
  // Query and hash are noise for a site address; a trailing slash is not a path.
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** The one message the boundary returns for a rejected address. */
export const SITE_URL_ERROR = 'must be a web address, like https://example.com';
