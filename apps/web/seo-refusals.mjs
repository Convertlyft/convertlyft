// The two refusal bodies every paid handler returns, moved out of
// seo-server.mjs unchanged so each action module can hold one copy.
//
// A refusal is a SENTENCE the owner reads, not a code. Both of these say what
// was not bought and what that means for the numbers on the page — "we could
// not measure this" never renders as "there is nothing wrong".
import { DataForSeoError } from './seo-client.mjs';

export function noTargets() {
  return {
    status: 'no_targets',
    reason:
      'Set up rank tracking first (the Rank tab) — the domain and market configured there are what this pull measures.',
  };
}

/** actionFailure as a body (actions return bodies; the HTTP status is
 *  lifted off the body's error class by the caller). */
export function actionFailureResult(_ws, error, what) {
  if (error instanceof DataForSeoError && error.haltTenant) {
    return {
      _status: 402,
      error: 'provider_payment_required',
      reason: `The search-data provider refused payment, so ${what} was not bought. Anything not measured today is missing, not unchanged.`,
    };
  }
  if (error instanceof DataForSeoError && error.contractDrift) {
    return {
      _status: 502,
      error: 'provider_contract_drift',
      reason: `The search-data provider changed its API, so ${what} was not bought. This needs a person.`,
    };
  }
  console.error(`seo action failed (${what}):`, error.message);
  return {
    _status: 502,
    error: 'provider_unavailable',
    reason: `The search-data provider would not answer, so ${what} did not happen. Nothing was recorded as measured.`,
  };
}
