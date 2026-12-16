/**
 * CVL-156 S3 — does this site clearly support ecommerce?
 *
 * Owner-named signal (2026-08-14): a PLATFORM FINGERPRINT. Narrow on purpose.
 *
 * The two alternatives were considered and rejected with reasons worth keeping,
 * because the obvious one is the wrong one:
 *
 *  - schema.org Product/Offer was the intuitive choice and is the tier CVL-105
 *    proved DEAD on modern Shopify: themes emit JSON-LD while the tracker
 *    matches DOM attributes and does not parse ld+json. It would have detected
 *    nothing on the exact platform it most needed to detect.
 *  - "≥N add_to_cart events already in history" is circular on a fresh install —
 *    those events only exist once autocapture is already on.
 *
 * This DETECTS, it never enables. A false positive costs the owner one declined
 * prompt and changes no data, which is what makes a narrow signal the right
 * trade: a missed detection is recoverable (the snippet attribute is still
 * there to set by hand), a silent enable is not.
 */

import { readBounded, siteFetch } from './csp-install-check';

export type EcommercePlatform = 'shopify' | 'woocommerce' | 'bigcommerce';

export interface EcommerceDetection {
  detected: boolean;
  platform: EcommercePlatform | null;
  /** What was matched, so a wrong answer can be argued with rather than guessed at. */
  evidence: string | null;
}

const NOT_DETECTED: EcommerceDetection = { detected: false, platform: null, evidence: null };

/**
 * Markers, each one a thing the platform itself puts on the page — not a thing
 * a store owner might coincidentally write. `Shopify.` as a JS global and
 * `cdn.shopify.com` are emitted by the platform; a body class of `woocommerce`
 * is set by the plugin. Ordered most to least specific.
 */
const MARKERS: Array<{ platform: EcommercePlatform; pattern: RegExp; evidence: string }> = [
  { platform: 'shopify', pattern: /\bShopify\s*\.\s*(?:theme|shop|routes|currency)\b/, evidence: 'Shopify JS global' },
  { platform: 'shopify', pattern: /cdn\.shopify\.com/, evidence: 'cdn.shopify.com asset' },
  { platform: 'woocommerce', pattern: /class="[^"]*\bwoocommerce(?:-page)?\b[^"]*"/, evidence: 'woocommerce body class' },
  { platform: 'woocommerce', pattern: /\/wp-content\/plugins\/woocommerce\//, evidence: 'WooCommerce plugin asset' },
  { platform: 'bigcommerce', pattern: /cdn\d*\.bigcommerce\.com/, evidence: 'BigCommerce CDN asset' },
];

/** Pure: given a page's HTML, is there a platform fingerprint on it? */
export function detectEcommerceInHtml(html: string): EcommerceDetection {
  if (!html) return NOT_DETECTED;
  for (const marker of MARKERS) {
    if (marker.pattern.test(html)) {
      return { detected: true, platform: marker.platform, evidence: marker.evidence };
    }
  }
  return NOT_DETECTED;
}

/**
 * Fetch the site and look. Every failure answers "not detected" rather than
 * throwing: this runs on the onboarding status read, and a site that is slow,
 * down, or blocking us must not take the wizard down with it. Not-detected is
 * also the safe answer — it offers nothing, which is exactly what we want when
 * we could not look.
 */
export async function detectEcommerce(
  siteUrl: string | null,
  fetchImpl: typeof fetch = siteFetch,
): Promise<EcommerceDetection> {
  if (!siteUrl) return NOT_DETECTED;
  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    return NOT_DETECTED;
  }
  // Only ever an ordinary web fetch of a customer's own public homepage.
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return NOT_DETECTED;

  try {
    // CVL-400 API-185: redirects are followed here, one hop at a time, each through the
    // address-checked fetch — `redirect: 'follow'` would let a hop reach an internal address.
    for (let hop = 0; hop <= 3; hop++) {
      const res = await fetchImpl(url.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
        headers: { accept: 'text/html' },
      });
      if (res.status >= 300 && res.status < 400) {
        // Release the hop's socket now rather than at the timeout.
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get('location');
        if (!location) return NOT_DETECTED;
        url = new URL(location, url);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return NOT_DETECTED;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return NOT_DETECTED;
      }
      // Read a bounded prefix: the fingerprints are in the head and early body,
      // and a full page could be many megabytes.
      return detectEcommerceInHtml(await readBounded(res, 400_000));
    }
    return NOT_DETECTED;
  } catch {
    return NOT_DETECTED;
  }
}
