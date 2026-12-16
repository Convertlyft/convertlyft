import { vendorUrl } from './vendor-endpoints.ts';
import {
  InvalidPropertyRefError,
  type GoogleApiRequest,
  type GoogleTransport,
} from './google-transport.ts';

/**
 * The thin Google Business Profile client — accounts, then each account's
 * locations (the asset-selection card), plus the daily performance metrics the
 * insight cards show. Ported from the old app's `lib/gbp-client.ts` (which
 * carried asset selection only); the performance read is new here, on the
 * same transport seam and the same scope the old consent already covered.
 * Version-pinned (v1 on all three hosts) in lib/vendor-endpoints.ts.
 *
 * QUOTA HONESTY: Business Profile API access is granted per OAuth client by
 * Google, separately from consent — and the PERFORMANCE API is a second grant
 * on top of that. A client without the grant answers these reads with quota /
 * permission errors; the route surfaces that as `grant_pending` ("Google
 * hasn't let us read this yet"), never as a broken connection and never as
 * invented numbers.
 */

export interface GbpLocation {
  /** Resource name, e.g. "locations/456" — the asset ref. */
  name: string;
  title: string;
}

export function gbpListAccountsRequest(): GoogleApiRequest {
  return { method: 'GET', url: vendorUrl('gbp_accounts', '/accounts') };
}

export function gbpListLocationsRequest(accountName: string): GoogleApiRequest {
  if (!/^accounts\/[^/?#\s]+$/.test(accountName)) {
    throw new InvalidPropertyRefError(`GBP account ref must be accounts/<id>: ${accountName}`);
  }
  return {
    method: 'GET',
    url:
      vendorUrl('gbp_info', `/${accountName}/locations`) +
      `?readMask=${encodeURIComponent('name,title')}&pageSize=100`,
  };
}

/** Every location across the grant's accounts, flattened. */
export async function gbpListLocations(transport: GoogleTransport): Promise<GbpLocation[]> {
  const accounts = await transport.send<{ accounts?: Array<{ name?: string }> }>(
    gbpListAccountsRequest(),
  );
  const out: GbpLocation[] = [];
  for (const account of accounts.accounts ?? []) {
    if (!account.name) continue;
    const body = await transport.send<{
      locations?: Array<{ name?: string; title?: string }>;
    }>(gbpListLocationsRequest(account.name));
    for (const location of body.locations ?? []) {
      if (!location.name) continue;
      out.push({ name: location.name, title: location.title ?? '' });
    }
  }
  return out;
}

// ── Daily performance metrics (the insight cards) ───────────────────────────

/** The metrics the cards show, as the API names them. Impressions are the
 *  four surface×device splits; the card sums them into one "views" number. */
export const GBP_DAILY_METRICS = [
  'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
  'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
  'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
  'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
  'BUSINESS_DIRECTION_REQUESTS',
  'CALL_CLICKS',
  'WEBSITE_CLICKS',
] as const;

export interface GbpPerformanceWindow {
  /** YYYY-MM-DD, inclusive both ends. */
  startDate: string;
  endDate: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateParts(date: string): { year: number; month: number; day: number } {
  if (!DATE_RE.test(date)) {
    throw new InvalidPropertyRefError(`GBP performance date must be YYYY-MM-DD: ${date}`);
  }
  const [year, month, day] = date.split('-').map(Number);
  return { year: year!, month: month!, day: day! };
}

/**
 * fetchMultiDailyMetricsTimeSeries on one location — one call for the whole
 * metric set and the whole window. The location name is validated before it
 * reaches a URL path segment, same rule as the accounts list.
 */
export function gbpPerformanceRequest(
  locationName: string,
  win: GbpPerformanceWindow,
): GoogleApiRequest {
  if (!/^locations\/[^/?#\s]+$/.test(locationName)) {
    throw new InvalidPropertyRefError(`GBP location ref must be locations/<id>: ${locationName}`);
  }
  const params = new URLSearchParams();
  for (const metric of GBP_DAILY_METRICS) params.append('dailyMetrics', metric);
  const start = dateParts(win.startDate);
  const end = dateParts(win.endDate);
  params.set('dailyRange.start_date.year', String(start.year));
  params.set('dailyRange.start_date.month', String(start.month));
  params.set('dailyRange.start_date.day', String(start.day));
  params.set('dailyRange.end_date.year', String(end.year));
  params.set('dailyRange.end_date.month', String(end.month));
  params.set('dailyRange.end_date.day', String(end.day));
  return {
    method: 'GET',
    url: vendorUrl('gbp_performance', `/${locationName}:fetchMultiDailyMetricsTimeSeries`) +
      `?${params.toString()}`,
  };
}

/** The card-shaped totals: impressions summed across the four splits, the
 *  three action metrics standing alone. Missing metrics read as 0 only when
 *  the call itself succeeded — an absent metric means Google measured none,
 *  not that we failed to ask. */
export interface GbpPerformanceTotals {
  views: number;
  calls: number;
  directions: number;
  website_clicks: number;
  days: number;
}

export async function gbpPerformanceTotals(
  transport: GoogleTransport,
  locationName: string,
  win: GbpPerformanceWindow,
): Promise<GbpPerformanceTotals> {
  const body = await transport.send<{
    multiDailyMetricTimeSeries?: Array<{
      dailyMetricTimeSeries?: Array<{
        dailyMetric?: string;
        timeSeries?: { datedValues?: Array<{ value?: string }> };
      }>;
    }>;
  }>(gbpPerformanceRequest(locationName, win));

  const totals: GbpPerformanceTotals = { views: 0, calls: 0, directions: 0, website_clicks: 0, days: 0 };
  for (const multi of body.multiDailyMetricTimeSeries ?? []) {
    for (const series of multi.dailyMetricTimeSeries ?? []) {
      const values = series.timeSeries?.datedValues ?? [];
      const sum = values.reduce((acc, v) => acc + (Number(v.value) || 0), 0);
      switch (series.dailyMetric) {
        case 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS':
        case 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH':
        case 'BUSINESS_IMPRESSIONS_MOBILE_MAPS':
        case 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH':
          totals.views += sum;
          // The longest dated series is the window's covered day count.
          totals.days = Math.max(totals.days, values.length);
          break;
        case 'CALL_CLICKS':
          totals.calls += sum;
          break;
        case 'BUSINESS_DIRECTION_REQUESTS':
          totals.directions += sum;
          break;
        case 'WEBSITE_CLICKS':
          totals.website_clicks += sum;
          break;
      }
    }
  }
  return totals;
}
