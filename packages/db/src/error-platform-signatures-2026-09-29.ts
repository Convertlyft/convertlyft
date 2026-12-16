/**
 * Platform and app PATH SIGNATURES — rule 7 of the one classifier (spec
 * docs/design/errors-room-2026-09-25.md §4.2, §4.5). These are ours, because no vendor ships them.
 *
 * Q2: there is NO per-workspace platform setting. Each signature identifies itself from the file's
 * host and path, so a Shopify store and a WordPress site are read by the same list. Host patterns
 * follow `detectStack` (apps/connect-server/lib/install-detect.ts:162-280).
 *
 * DELIBERATELY ABSENT — the owner's own code, which rule 8 decides by an EXACT host match:
 *   - theme files: Shopify `/cdn/shop/t/<n>/assets/…`, WordPress `/wp-content/themes/…` (Q1: code the
 *     owner can change is theirs, whoever wrote it);
 *   - build output: Next `/_next/static/…`, Vite `/assets/…`, a React bundle — on the owner's host
 *     that IS the owner's code; on anyone else's host we cannot say whose it is.
 * A signature never produces `yours`. Only an exact host match does.
 *
 * Dated in the filename with the lists it ships beside (`error-owner-lists-2026-09-29.ts`): a
 * change here is a new file and a new OWNER_RULES_VERSION.
 */

export interface PlatformSignature {
  /** What the entry is, for the person arguing with it. */
  readonly id: string;
  readonly outcome: 'platform' | 'apps';
  /** Exact host; or `.example.com` for that domain and every subdomain. Omitted: any host. */
  readonly host?: string;
  /** A path fragment found anywhere in the path (a WordPress site can live in a sub-folder). Omitted: any path. */
  readonly path?: string;
}

export const PLATFORM_SIGNATURES: readonly PlatformSignature[] = [
  // Shopify — its own code, served from the shop's domain as well as its CDN.
  { id: 'shopify.shopifycloud', outcome: 'platform', path: '/cdn/shopifycloud/' },
  { id: 'shopify.wpm', outcome: 'platform', path: '/cdn/wpm/' },
  { id: 'shopify.web-pixels', outcome: 'platform', path: '/web-pixels@' },
  { id: 'shopify.checkouts', outcome: 'platform', path: '/checkouts/' },
  { id: 'shopify.cdn-shopifycloud', outcome: 'platform', host: 'cdn.shopify.com', path: '/shopifycloud/' },
  { id: 'shopify.cdn-storefront', outcome: 'platform', host: 'cdn.shopify.com', path: '/storefront/' },
  { id: 'shopify.telemetry', outcome: 'platform', host: '.shopifysvc.com' },
  // Shopify theme app extensions: an app's code, served from Shopify's CDN.
  { id: 'shopify.app-extensions', outcome: 'apps', host: 'cdn.shopify.com', path: '/extensions/' },

  // WordPress — core is the platform, plugins are apps, themes are the owner's (rule 8).
  { id: 'wordpress.core', outcome: 'platform', path: '/wp-includes/' },
  { id: 'wordpress.plugins', outcome: 'apps', path: '/wp-content/plugins/' },

  // Hosted builders.
  { id: 'wix.parastorage', outcome: 'platform', host: 'static.parastorage.com' },
  { id: 'wix.static', outcome: 'platform', host: '.wixstatic.com' },
  { id: 'squarespace.static', outcome: 'platform', host: 'static1.squarespace.com' },
  { id: 'webflow.assets', outcome: 'platform', host: '.website-files.com' },
  { id: 'framer.assets', outcome: 'platform', host: '.framerusercontent.com' },

  // Tag managers, analytics, ads and widgets the owner added — `apps`.
  { id: 'google.tag-manager', outcome: 'apps', host: '.googletagmanager.com' }, // gtm.js and gtag/js
  { id: 'google.analytics', outcome: 'apps', host: '.google-analytics.com' },
  { id: 'google.ad-services', outcome: 'apps', host: '.googleadservices.com' },
  { id: 'google.doubleclick', outcome: 'apps', host: '.doubleclick.net' },
  { id: 'google.syndication', outcome: 'apps', host: '.googlesyndication.com' },
  { id: 'google.pagead', outcome: 'apps', host: 'www.google.com', path: '/pagead/' },
  { id: 'meta.pixel', outcome: 'apps', host: 'connect.facebook.net' },
  { id: 'tiktok.pixel', outcome: 'apps', host: 'analytics.tiktok.com' },
  { id: 'microsoft.clarity', outcome: 'apps', host: '.clarity.ms' },
  { id: 'microsoft.uet', outcome: 'apps', host: 'bat.bing.com' },
  { id: 'pinterest.tag', outcome: 'apps', host: 's.pinimg.com' },
  { id: 'snap.pixel', outcome: 'apps', host: 'sc-static.net' },
  { id: 'klaviyo', outcome: 'apps', host: '.klaviyo.com' },
  { id: 'hotjar', outcome: 'apps', host: '.hotjar.com' },
  { id: 'intercom', outcome: 'apps', host: '.intercom.io' },
  { id: 'intercom.cdn', outcome: 'apps', host: '.intercomcdn.com' },
  { id: 'tidio', outcome: 'apps', host: '.tidio.co' },
  { id: 'judge.me', outcome: 'apps', host: '.judge.me' },
  { id: 'posthog', outcome: 'apps', host: '.posthog.com' },
  { id: 'sentry', outcome: 'apps', host: '.sentry-cdn.com' },
];
