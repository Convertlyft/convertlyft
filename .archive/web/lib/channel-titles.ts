/**
 * CVL-127 — the one provider→display-name map, in lib so BOTH directions can
 * reach it without a lib→app edge: the digest/fix-instruction copy (lib)
 * and the channel-card copy (app) compose from here. Client-safe: constants
 * only, no imports.
 *
 * ORDER IS THE CATALOG ORDER (lib/connect-channels CHANNEL_CATALOG, pinned
 * by test) — the card grid's pre-fetch render derives from these keys, so a
 * divergent order here would make the cards visibly reorder when the
 * server's answer lands.
 */
export const PROVIDER_TITLES = {
  google_search_console: 'Google Search Console',
  google_ads: 'Google Ads',
  google_analytics: 'Google Analytics',
  google_my_business: 'Google Business Profile',
  github: 'GitHub',
  gitlab: 'GitLab',
  meta: 'Meta (Facebook & Instagram)',
} as const;

export type TitledProvider = keyof typeof PROVIDER_TITLES;
