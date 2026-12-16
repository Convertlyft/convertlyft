import { parseIp } from './adreview-ip';
import { inRangeTable, rangeTable } from './datacenter-ip';
import { GOOGLE_RANGES } from './google-ranges.data';

/**
 * CVL-569: which of Google's published address lists holds a sender (google-ranges.data.ts, refreshed by
 * scripts/refresh-google-ranges.mjs, never fetched at request time). The tag's 504s on /api/replay/rec came from 4–9 s
 * visits with no engagement, from cities beside Google data centres. Our own signal names the list, so the next 504
 * says what sent it. The address itself is never kept.
 *
 * - google_crawler: Google's common crawlers (Googlebot and the rest).
 * - google_fetcher: Google's user-triggered fetchers (a link check, a preview, …).
 * - google: any other Google address, people's included.
 * The special crawlers (ad review) are adreview-ip.ts.
 */
export { GOOGLE_RANGES };

export type GoogleNet = 'google_crawler' | 'google_fetcher' | 'google';

const TABLES = ([['google_crawler', GOOGLE_RANGES.crawler], ['google_fetcher', GOOGLE_RANGES.fetcher], ['google', GOOGLE_RANGES.google]] as const)
  .map(([net, list]) => ({ net, v4: rangeTable(list.v4, false, 'google'), v6: rangeTable(list.v6, true, 'google') }));

/** The first list (in the order above) holding the address, else null. Anything unparseable is null. */
export function googleNetOf(ip: string): GoogleNet | null {
  const parsed = parseIp(ip);
  if (!parsed) return null;
  const [v6, value] = parsed;
  for (const t of TABLES) if (inRangeTable(v6 ? t.v6 : t.v4, value)) return t.net;
  return null;
}

/** CVL-569 (Orch 10 Nov, B; owner Q45b): Google's published crawlers and user-triggered fetchers are automated by its
 *  own documentation, so they are bots, as ad-review addresses are (adreview-ip.ts). Any other Google address is not. */
export function isGoogleBotAddress(ip: string): boolean {
  const net = googleNetOf(ip);
  return net === 'google_crawler' || net === 'google_fetcher';
}
