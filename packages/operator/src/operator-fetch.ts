import type { GoogleTransport } from './google-transport';
import type { ConnectProvider } from './connect-channels';
import type { CannotMeasureReason, FetchOne } from './operator-pull';
import { gscQueryByPage, type GscWindow } from './gsc-client';
import { ga4RunReport } from './ga4-client';
import { adsCampaignPerfPull, adsCustomerContext } from './ads-client';

/**
 * CVL-86 s2c-3 — the per-provider fetchers behind operatorPull's FetchOne
 * contract: each provider's existing thin client, wrapped so the pull layer
 * never has to know a vendor.
 *
 * THIS MODULE OWNS THE ERROR CLASSIFICATION, because it is the only code
 * that sees the vendor's status. The split is a judgement about what is
 * TRUE, not about convenience:
 *
 *   401  → needs_reauth. The grant itself stopped being accepted; the
 *          owner reconnecting genuinely fixes it.
 *   403 / 400 / any named refusal (UNSUPPORTED_VERSION, PERMISSION_DENIED)
 *        → vendor_refused. The vault already proved our auth, so this is a
 *          scope, a grant, an API not enabled, or our own version drift —
 *          we do NOT know which, and telling the owner to press Reconnect
 *          would be a diagnosis nothing supports.
 *   429 / 5xx / anything unrecognised
 *        → retryable. Weather. It says nothing about the tenant's data.
 */

/** The reporting window a run reads over — the same shape both clients take. */
export type OperatorWindow = GscWindow;

function classify(
  error: unknown,
): { ok: false; retryable: true } | { ok: false; reason: CannotMeasureReason } {
  const message = error instanceof Error ? error.message : String(error);
  // ANCHORED on the transports' own format — never a free scan. The
  // parenthesised token is up to 200 chars of the vendor's own prose, so
  // "responded 500 (rate limit 401 per minute)" must not read as an auth
  // failure and send an owner to press Reconnect during an outage.
  const status = /\bresponded (\d{3})\b/.exec(message)?.[1];
  // No status at all = not a transport answer: a bad property ref, an
  // unconfigured client, a programming fault. RETHROW so operator-pull
  // logs it — swallowing it as weather is how a permanent bug hides.
  if (!status) throw error;
  if (status === '401') return { ok: false, reason: 'needs_reauth' };
  if (status === '400' || status === '403' || status === '404') {
    return { ok: false, reason: 'vendor_refused' };
  }
  // 429, 5xx, and every other status: weather, retry rather than claim.
  return { ok: false, retryable: true };
}

async function fetchProvider(
  provider: ConnectProvider,
  transport: GoogleTransport,
  assetRef: string,
  win: OperatorWindow,
): Promise<{ ok: true; doc: unknown } | { ok: false; retryable: true } | { ok: false; reason: CannotMeasureReason }> {
  // The envelope carries ONLY what we measured. No account_tz here: GSC
  // buckets in Pacific, GA4 in the property's own zone, and stamping 'UTC'
  // would be a fact about the tenant that nothing measured (the SEO pack
  // requires pulled_at + evidence; the paid pack's tz comes from the Ads
  // customer record below, which is real). `covers` names the period, so a
  // pack can never silently compare a week against a day.
  const meta = {
    pulled_at: new Date().toISOString(),
    evidence: 'platform-reported' as const,
    covers: { start: win.startDate, end: win.endDate },
  };
  switch (provider) {
    // CVL-17 — GitLab is a DEPLOY TARGET, not a data source. `ConnectProvider`
    // is a custody fact (brokered by Pipedream), and a pack declares what it
    // reads in `PROVIDERS_OF` — a closed list no pack names this in. Reaching
    // here means a pack asked to pull a channel nothing can pull, which is our
    // bug and not weather: `classify` rethrows an error carrying no transport
    // status, so it surfaces as a permanent fault instead of a retry loop.
    case 'gitlab':
      throw new Error(`operatorFetch: ${provider} is a deploy target, not a data source`);
    case 'google_search_console': {
      const rows = await gscQueryByPage(transport, assetRef, win);
      return { ok: true, doc: { meta, rows } };
    }
    case 'google_analytics': {
      const rows = await ga4RunReport(transport, assetRef, win);
      return { ok: true, doc: { meta, rows } };
    }
    case 'google_ads': {
      // The Ads envelope carries the account's real currency and timezone —
      // the packs refuse a money row without them.
      const context = await adsCustomerContext(transport, assetRef);
      const pull = await adsCampaignPerfPull(transport, assetRef, win, context);
      return {
        ok: true,
        doc: {
          ...pull.doc,
          meta: { ...pull.doc.meta, covers: meta.covers },
          keyword_layer_present: pull.keyword_layer_present,
        },
      };
    }
    case 'google_my_business':
      // GBP's operator read is not built (its analytics endpoints are a
      // separate slice). OUR gap — calling it a provider refusal would
      // misattribute it to Google and hand the owner a task that cannot
      // lift the limit.
      return { ok: false, reason: 'not_implemented' };
  }
}

/** Bind a window, get the FetchOne operatorPull expects. */
export function operatorFetchOne(win: OperatorWindow): FetchOne {
  return async (provider, transport, assetRef) => {
    try {
      return await fetchProvider(provider, transport, assetRef, win);
    } catch (error) {
      return classify(error);
    }
  };
}
