import { vendorUrl } from './vendor-endpoints';
import { InvalidPropertyRefError, type GoogleApiRequest, type GoogleTransport } from './google-transport';

/**
 * SEO S3 (CVL-91) — the thin GA4 client. Read-only, keyed to the landing page
 * path so its rows join the same CVL path table GSC does. OUR code over the
 * injected transport (proxy primary, direct fallback); no credential is held
 * here. SCOPE DISCIPLINE: analytics.readonly, nothing wider.
 */

export const GA4_SCOPE_READONLY = 'https://www.googleapis.com/auth/analytics.readonly';

export interface Ga4Window {
  startDate: string;
  endDate: string;
}

export interface Ga4PathRow {
  path: string;
  sessions: number;
  engagedSessions: number;
  conversions: number;
}

export interface Ga4Property {
  /** Resource name, e.g. "properties/123456". */
  property: string;
  displayName: string;
}

/** runReport basics per landing page. The dimension is
 *  landingPagePlusQueryString (GA4's landing-page dimension); we strip the query
 *  on parse to key by path, matching CVL's path column. */
/** A GA4 property id, accepted either bare (`123456`) or as the resource name
 *  the admin API returns (`properties/123456`) and normalised to bare digits.
 *  Anything else is a caller bug — typed error here, not an opaque Google 400. */
function ga4PropertyDigits(propertyId: string): string {
  const m = /^(?:properties\/)?(\d+)$/.exec(propertyId);
  if (!m) {
    throw new InvalidPropertyRefError(
      `GA4 property id must be numeric or properties/<id>: ${propertyId}`,
    );
  }
  return m[1]!;
}

export function ga4RunReportRequest(propertyId: string, win: Ga4Window): GoogleApiRequest {
  const id = ga4PropertyDigits(propertyId);
  return {
    method: 'POST',
    url: vendorUrl('ga4_data', `/properties/${encodeURIComponent(id)}:runReport`),
    data: {
      dateRanges: [{ startDate: win.startDate, endDate: win.endDate }],
      dimensions: [{ name: 'landingPagePlusQueryString' }],
      metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'conversions' }],
    },
  };
}

/** The tenant's GA4 properties — read-only, via the Admin API account summaries. */
export function ga4ListPropertiesRequest(): GoogleApiRequest {
  return { method: 'GET', url: vendorUrl('ga4_admin', '/accountSummaries') };
}

interface Ga4ReportBody {
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>;
    metricValues?: Array<{ value?: string }>;
  }>;
}

/** Strip a query string / fragment so the landing page keys to a CVL path. */
function toPath(landingPage: string): string {
  const q = landingPage.indexOf('?');
  const h = landingPage.indexOf('#');
  const cut = [q, h].filter((i) => i >= 0);
  return cut.length ? landingPage.slice(0, Math.min(...cut)) : landingPage;
}

export async function ga4RunReport(
  transport: GoogleTransport,
  propertyId: string,
  win: Ga4Window,
): Promise<Ga4PathRow[]> {
  const body = await transport.send<Ga4ReportBody>(ga4RunReportRequest(propertyId, win));
  // Sum by path: two landing rows differing only in query string collapse onto
  // one path, so the join key is unique.
  const byPath = new Map<string, Ga4PathRow>();
  for (const row of body.rows ?? []) {
    const path = toPath(row.dimensionValues?.[0]?.value ?? '');
    if (!path) continue;
    const m = row.metricValues ?? [];
    const existing = byPath.get(path) ?? { path, sessions: 0, engagedSessions: 0, conversions: 0 };
    existing.sessions += Number(m[0]?.value ?? 0);
    existing.engagedSessions += Number(m[1]?.value ?? 0);
    existing.conversions += Number(m[2]?.value ?? 0);
    byPath.set(path, existing);
  }
  return [...byPath.values()];
}

export async function ga4ListProperties(transport: GoogleTransport): Promise<Ga4Property[]> {
  const body = await transport.send<{
    accountSummaries?: Array<{ propertySummaries?: Array<{ property?: string; displayName?: string }> }>;
  }>(ga4ListPropertiesRequest());
  const out: Ga4Property[] = [];
  for (const account of body.accountSummaries ?? []) {
    for (const p of account.propertySummaries ?? []) {
      out.push({ property: p.property ?? '', displayName: p.displayName ?? '' });
    }
  }
  return out;
}
