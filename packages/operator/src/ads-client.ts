import {
  InvalidPropertyRefError,
  type GoogleApiRequest,
  type GoogleTransport,
} from './google-transport';
import { VENDOR_ENDPOINTS, vendorUrl } from './vendor-endpoints';

/**
 * Connect S3 (CVL-125) — the thin Google Ads client: ONE read-only call,
 * listAccessibleCustomers, used solely to populate the asset-selection card.
 *
 * VERSION PIN (panel v2): the second sanctioned exception to the
 * no-vendor-versions rule — the version lives in ADS_API_VERSION so the
 * CVL-87 canary can assert the pinned endpoint still answers.
 *
 * SCOPE HONESTY (panel M7): Google Ads has NO read-only OAuth scope — the
 * grant is manage-capable. The consent copy owns that disclosure; this client
 * still only ever reads.
 *
 * DEVELOPER TOKEN (live-measured 2026-08-12): the raw Connect proxy injects
 * OAuth credentials but NO developer token — Google answers
 * DEVELOPER_TOKEN_PARAMETER_MISSING. So the token is adapter config, exactly
 * as the owner decision on CVL-122 pinned it: GOOGLE_ADS_DEVELOPER_TOKEN, a
 * server secret, attached per-request here and carried by both transports
 * (the proxy forwards it x-pd-proxy- prefixed). Absent token = the request
 * still goes out and Google's error names what's missing; the card's honest
 * "Google hasn't let us read this yet" line covers it.
 */

/** The pin lives in lib/vendor-endpoints (CVL-87's single source of
 *  truth) and is re-exported here for the callers that name it. Majors die
 *  ~1 year after release; UNSUPPORTED_VERSION from Google = bump the
 *  config, one line, one file. */
export const ADS_API_VERSION = VENDOR_ENDPOINTS.google_ads.version;

export interface AdsCustomer {
  /** Bare digits, e.g. "1234567890" — the id the API addresses. */
  customerId: string;
  /** The id as people read it in the Ads UI, e.g. "123-456-7890". */
  display: string;
}

export function adsListAccessibleCustomersRequest(): GoogleApiRequest {
  const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  return {
    method: 'GET',
    url: vendorUrl('google_ads', '/customers:listAccessibleCustomers'),
    ...(devToken ? { headers: { 'developer-token': devToken } } : {}),
  };
}

/** The customers this grant can read. Malformed resource names are dropped,
 *  not guessed at. */
// ponytail: ids only — descriptive names need a per-customer GoogleAdsService
// query; add when the bare id proves insufficient on the selection card.
export async function adsListAccessibleCustomers(
  transport: GoogleTransport,
): Promise<AdsCustomer[]> {
  const body = await transport.send<{ resourceNames?: string[] }>(
    adsListAccessibleCustomersRequest(),
  );
  const out: AdsCustomer[] = [];
  for (const name of body.resourceNames ?? []) {
    const m = /^customers\/(\d{10})$/.exec(name);
    if (!m) continue;
    const id = m[1]!;
    out.push({
      customerId: id,
      display: `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}`,
    });
  }
  return out;
}

// ── CVL-94: the GAQL read layer ─────────────────────────────────────────────
//
// The S6a/S6b script packs are JSON-in/JSON-out and never call Google — the
// docs these pulls emit ARE their input contract, mirrored byte-for-byte from
// the packs' fixtures: a mandatory meta envelope {pulled_at, account_tz,
// currency_code, evidence} plus rows[]. Numbers stay as Google reports them
// (conversions are FRACTIONAL — never rounded to an integer count).

function adsCustomerDigits(customerRef: string): string {
  const m = /^(?:customers\/)?(\d+)$/.exec(customerRef);
  if (!m) {
    throw new InvalidPropertyRefError(`Ads customer ref must be digits or customers/<id>: ${customerRef}`);
  }
  return m[1]!;
}

/** The ONE way a GAQL string reaches Google: POST googleAds:search (a GET
 *  404s regardless of version — measured 2026-08-11), version-pinned, the
 *  developer token attached when configured. */
export function adsSearchRequest(customerRef: string, query: string): GoogleApiRequest {
  const id = adsCustomerDigits(customerRef);
  const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  return {
    method: 'POST',
    url: vendorUrl('google_ads', `/customers/${id}/googleAds:search`),
    data: { query },
    ...(devToken ? { headers: { 'developer-token': devToken } } : {}),
  };
}

/** Campaign performance over a WINDOW — the paid_math doc's field set.
 *  Ranged deliberately: campaign reports accept BETWEEN (only click_view is
 *  one-day-per-query by API rule), and a single-day spend pull beside a
 *  week of organic sessions would have packs comparing incomparable
 *  periods with no way to notice. */
export function adsCampaignPerfQuery(win: { startDate: string; endDate: string }): string {
  return (
    'SELECT campaign.name, campaign.status, campaign.advertising_channel_type, ' +
    'metrics.cost_micros, metrics.clicks, metrics.impressions, ' +
    'metrics.conversions, metrics.conversions_value ' +
    `FROM campaign WHERE segments.date BETWEEN '${win.startDate}' AND '${win.endDate}'`
  );
}

/** click_view is ONE day per query by API rule, and expires at 90 days with
 *  no backfill — the daily harvest is the only exact click→keyword join.
 *  gclid only: no click_view.gbraid field exists, and privacy-path clicks
 *  can never resolve to a keyword. */
export function adsClickViewQuery(day: string): string {
  return `SELECT click_view.gclid, metrics.clicks FROM click_view WHERE segments.date = '${day}'`;
}

/** Quality signals: the quality_info triplet (today's snapshot) AND the
 *  date-segmented historical_* scores, which give a real before-value
 *  without daily snapshotting. */
export function adsQualityQuery(day: string): string {
  return (
    'SELECT campaign.name, ad_group.name, ad_group_criterion.keyword.text, ' +
    'ad_group_criterion.quality_info.post_click_quality_score, ' +
    'ad_group_criterion.quality_info.creative_quality_score, ' +
    'ad_group_criterion.quality_info.search_predicted_ctr, ' +
    'metrics.historical_quality_score, metrics.historical_landing_page_quality_score ' +
    `FROM keyword_view WHERE segments.date = '${day}'`
  );
}

/** The envelope facts + the auto-tagging fact the gclid join depends on. */
export function adsCustomerContextQuery(): string {
  return 'SELECT customer.currency_code, customer.time_zone, customer.auto_tagging_enabled FROM customer';
}

export interface AdsCustomerContext {
  currency_code: string;
  account_tz: string;
  /** false = paid sessions cannot carry a resolvable gclid — say so before
   *  promising any click-level join. */
  auto_tagging_enabled: boolean;
}

export interface AdsDocMeta {
  pulled_at: string;
  account_tz: string;
  currency_code: string;
  evidence: 'platform-reported';
}

function docMeta(context: AdsCustomerContext): AdsDocMeta {
  return {
    pulled_at: new Date().toISOString(),
    account_tz: context.account_tz,
    currency_code: context.currency_code,
    evidence: 'platform-reported',
  };
}

interface AdsSearchBody {
  results?: Array<{
    customer?: { currencyCode?: string; timeZone?: string; autoTaggingEnabled?: boolean };
    campaign?: { name?: string; status?: string; advertisingChannelType?: string };
    clickView?: { gclid?: string };
    metrics?: {
      costMicros?: string | number;
      clicks?: string | number;
      impressions?: string | number;
      conversions?: number;
      conversionsValue?: number;
    };
  }>;
}

export async function adsCustomerContext(
  transport: GoogleTransport,
  customerRef: string,
): Promise<AdsCustomerContext> {
  const body = await transport.send<AdsSearchBody>(
    adsSearchRequest(customerRef, adsCustomerContextQuery()),
  );
  const customer = body.results?.[0]?.customer;
  return {
    currency_code: customer?.currencyCode ?? '',
    account_tz: customer?.timeZone ?? '',
    auto_tagging_enabled: customer?.autoTaggingEnabled === true,
  };
}

export interface AdsCampaignPerfRow {
  campaign: string;
  status: string;
  cost_micros: number;
  clicks: number;
  impressions: number;
  conversions: number;
  conversions_value: number;
}

export interface AdsCampaignPerfPull {
  doc: { meta: AdsDocMeta; rows: AdsCampaignPerfRow[] };
  /** false = every campaign is Performance Max: no ad groups, no keywords,
   *  no ad_group_criterion — keyword-level pulls would return nothing and
   *  must be REFUSED, never rendered as an empty keyword table. */
  keyword_layer_present: boolean;
}

export async function adsCampaignPerfPull(
  transport: GoogleTransport,
  customerRef: string,
  win: { startDate: string; endDate: string },
  context: AdsCustomerContext,
): Promise<AdsCampaignPerfPull> {
  const body = await transport.send<AdsSearchBody>(
    adsSearchRequest(customerRef, adsCampaignPerfQuery(win)),
  );
  const results = body.results ?? [];
  const rows: AdsCampaignPerfRow[] = results.map((r) => ({
    campaign: r.campaign?.name ?? '',
    status: r.campaign?.status ?? '',
    cost_micros: Number(r.metrics?.costMicros ?? 0),
    clicks: Number(r.metrics?.clicks ?? 0),
    impressions: Number(r.metrics?.impressions ?? 0),
    conversions: r.metrics?.conversions ?? 0,
    conversions_value: r.metrics?.conversionsValue ?? 0,
  }));
  return {
    doc: { meta: docMeta(context), rows },
    keyword_layer_present: results.some(
      (r) => (r.campaign?.advertisingChannelType ?? '') !== 'PERFORMANCE_MAX',
    ),
  };
}

export interface AdsClickViewDoc {
  meta: AdsDocMeta;
  keyword_layer_present: boolean;
  rows: Array<{ gclid: string; clicks: number }>;
}

/** The click_harvest doc: clicks SUMMED per gclid (never row counts), null
 *  gclids dropped — a privacy-path click can never resolve, and pretending
 *  otherwise would invent a join. */
export async function adsClickViewDoc(
  transport: GoogleTransport,
  customerRef: string,
  day: string,
  opts: { context: AdsCustomerContext; keywordLayerPresent: boolean },
): Promise<AdsClickViewDoc> {
  const body = await transport.send<AdsSearchBody>(
    adsSearchRequest(customerRef, adsClickViewQuery(day)),
  );
  const byGclid = new Map<string, number>();
  for (const r of body.results ?? []) {
    const gclid = r.clickView?.gclid;
    if (!gclid) continue;
    byGclid.set(gclid, (byGclid.get(gclid) ?? 0) + Number(r.metrics?.clicks ?? 0));
  }
  return {
    meta: docMeta(opts.context),
    keyword_layer_present: opts.keywordLayerPresent,
    rows: [...byGclid.entries()].map(([gclid, clicks]) => ({ gclid, clicks })),
  };
}
