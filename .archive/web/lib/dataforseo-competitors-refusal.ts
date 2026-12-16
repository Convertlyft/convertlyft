import 'server-only';
import { DataForSeoError } from './dataforseo-client';
import { postFailureStatus } from './dataforseo-rank-tasks';

/**
 * CVL-96 S8b seam 2 — WHAT A REFUSED VENDOR ANSWER MEANS, WHAT IT COST, AND
 * WHAT IT IS CALLED.
 *
 * A sibling of `dataforseo-competitors-run.ts` because the runner's subject is
 * the order calls are made in, and this one's is the single question the runner
 * kept answering wrong: a `catch` block reached, holding a typed error the
 * transport went to deliberate trouble to populate.
 *
 * The whole module exists because three bare `catch {}` blocks threw away
 * `DataForSeoError.envelope.costUsd`, `haltTenant`, `contractDrift` and the
 * `DataForSeoMeteringError` class — which is `envelope.cost ?? 0` (the defect
 * the S8a ticket comment names as having "invented a $0 spend and blinded the
 * shared-account backstop") reimplemented as control flow.
 */

/** The four ways a thrown vendor error can end a competitor scan. */
export type CompetitorScanFailure =
  | 'failed'
  | 'halted_tenant'
  | 'contract_drift'
  | 'metering_failure';

/**
 * WHAT A THROW MEANS, read off the error's own fields rather than flattened.
 *
 * It delegates to seam 1's `postFailureStatus` instead of restating the ladder:
 * the split (a metering error stops; `contractDrift` pages; `haltTenant` means
 * the tenant's data is MISSING, not unchanged) is the manual's, one copy of it
 * is enough, and a second would be one more thing to drift. The narrowing is
 * the only difference — a competitor scan cannot end `ran` or `halted_budget`
 * from a throw — and it is written as a whitelist so a new `RankBatchStatus`
 * cannot arrive here unnoticed.
 */
export function scanFailureStatus(error: unknown): CompetitorScanFailure {
  const status = postFailureStatus(error);
  return status === 'contract_drift' || status === 'halted_tenant' || status === 'metering_failure'
    ? status
    : 'failed';
}

/**
 * WHAT A REFUSING ENVELOPE SAID IT CHARGED — READ, never inferred from the
 * error's class.
 *
 * `readEnvelope` throws `DataForSeoError` carrying `{costUsd, taskCount}` for
 * every non-20000 envelope, and that field exists on this branch because the
 * team ruled that "a refusing envelope is free" was an assumption rather than a
 * fact: the manual's §1 code table classifies codes for retry/halt/page and
 * nowhere prices them. Zero when the failure produced no readable envelope at
 * all (a timeout, a gateway 502, a non-2xx with no body) — there is genuinely
 * no figure there — and zero when the envelope's own `cost` was not a finite
 * number, which arrives as `DataForSeoMeteringError` and stops the scan through
 * `scanFailureStatus` rather than being metered as nothing.
 */
export function refusalCostUsd(error: unknown): number {
  if (!(error instanceof DataForSeoError)) return 0;
  const cost = error.envelope?.costUsd;
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0;
}

/**
 * WHY THE LOOKUP DID NOT HAPPEN, in the four classes the transport can tell
 * apart — seam 1's `stopSentence` shape, said about a competitor lookup.
 *
 * The split is not decoration. Flattening all four to one sentence tells an
 * owner whose account has run out of credit that their competitor list simply
 * did not change today, and manual §1 is explicit that a halted tenant's data
 * is recorded as MISSING, never as unchanged. So the two branches that mean "we
 * do not know what today held" are the two that may not end "this list is the
 * one we already had".
 */
export function competitorStopSentence(status: CompetitorScanFailure): string {
  switch (status) {
    case 'halted_tenant':
      return (
        'The search-data account would not accept our request, so we did not look up who else ' +
        'ranks for this site today. Treat today as missing rather than as a day nothing changed.'
      );
    case 'contract_drift':
      return (
        'The search-data provider’s interface no longer answers the way we depend on, so we did ' +
        'not look up who else ranks for this site today. This list is the one we already had.'
      );
    case 'metering_failure':
      // "That call" and not "that lookup": this sentence is also reached from
      // the free status check, where the lookup had not happened yet and an
      // owner would be reading a clause with no antecedent.
      return (
        'The provider’s reply did not say what that call cost, so we stopped rather than record a ' +
        'spend we cannot read. We did not look up who else ranks for this site today, and today ' +
        'is missing rather than a day nothing changed.'
      );
    default:
      return (
        'We could not look up who else ranks for this site today, so this list is the one we ' +
        'already had.'
      );
  }
}
