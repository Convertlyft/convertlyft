import {
  SEO_RANK_BATCH_RUN_TYPE,
  addRunCostWithinBudget,
  dailyOperatorSpend,
  latestLinkGapPull,
  operatorCostCap,
  recordLinkGapPull,
  trackedCompetitorDomains,
  holdPlatformSpend,
  releasePlatformSpend,
  spendBlockReason,
  type BudgetedMeterResult,
  type PgDriver,
} from '@convertlyft/db';
import { recordVendorCall } from '../vendor-calls.mjs';
import { dataForSeoAccount } from './dataforseo-account';
import { dataForSeoPost } from './dataforseo-client';
import { budgetGate } from './dataforseo-rank-preflight';
import { chargedAnywayClause, competitorMeteringSentence } from './dataforseo-competitors';
import { refusalCostUsd, scanFailureStatus, type CompetitorScanFailure } from './dataforseo-competitors-refusal';
import { BACKLINKS_CADENCE_DAYS, backlinksDueOn } from './dataforseo-backlinks';
import {
  BACKLINKS_DOMAIN_INTERSECTION_PATH,
  LINK_GAP_ASKED_AS,
  LINK_GAP_ROW_LIMIT,
  linkGapPrice,
  linkGapRequest,
  readLinkGap,
  type LinkGapResult,
} from './dataforseo-link-gap';

/**
 * CVL-264 — the caller `dataforseo-link-gap.ts` was written to wait for.
 *
 * Seam 2 of S8b computed "which sites link to my competitors and not to me"
 * and stopped, on purpose: "a figure an owner reads has to come out of a
 * SELECT — not out of a value a function returned." Migration `0066` is that
 * SELECT's table and this is the half that fills it.
 *
 * THE LADDER IS `refreshBacklinkProfile`'S, NOT A NEW ONE, and that is
 * deliberate rather than lazy — the two seams buy from the same vendor under
 * the same ceiling, and a second spending ladder is a second place for the
 * order of "meter, then decide" to be got wrong:
 *
 *   our own last pull → is it even due? → free pre-flight → price map
 *   → ceiling gate → one paid POST → meter the envelope → persist → read back
 *
 * THE CADENCE IS THE BACKLINKS ONE, AND IT IS THE SAME INDEX. Both endpoints
 * read the vendor's backlinks index, so `backlinksDueOn` is the right clock and
 * a second constant would be a second answer to one question. It is the same
 * reason `refreshBacklinkProfile` enforces the cadence against OUR newest row:
 * the vendor publishes no index date for either endpoint.
 *
 * NO SECOND METER AND NO SECOND CEILING. `operator_runs.cost_usd` through
 * `addRunCostWithinBudget`, under the tenant's own
 * `operator_daily_cost_cap_usd` — CVL-86's, like every other caller.
 *
 * THIS FILE COMPOSES NO OWNER SENTENCE ABOUT THE GAP ITSELF. It says what it
 * spent and what it stopped for; what the rows MEAN is a report's job, and the
 * rows are in a table now so that report can SELECT them. Building the sentence
 * here would put a figure in front of an owner that came from a value this
 * function was holding, which is the exact thing seam 2 refused to do.
 */

export type LinkGapPullStatus =
  | 'pulled'
  | 'not_due'
  | 'no_competitors'
  | 'contract_drift'
  | 'halted_budget'
  | 'metering_failure'
  | CompetitorScanFailure;

export interface LinkGapPullOutcome {
  status: LinkGapPullStatus;
  /** What the envelopes said they charged, summed over this pull. */
  chargedUsd: number;
  /** Whether every one of those charges reached `operator_runs.cost_usd`.
   *  False is a metering hole, not a free call. */
  chargeRecorded: boolean;
  sentence: string;
}

export interface LinkGapPullOptions {
  workspaceId: string;
  runDate: string;
  runId: string;
  attempt: number;
  targetDomain: string;
  capUsd?: number;
}

/** CVL-712: its one paid call holds its quote on the platform day (0539) from after its site check until its bill is
 *  metered, and lets go however it ends. */
export async function refreshLinkGap(
  db: PgDriver,
  opts: LinkGapPullOptions,
): Promise<LinkGapPullOutcome> {
  const held: { hold?: string } = {};
  try {
    return await heldLinkGap(db, opts, held);
  } finally {
    await releasePlatformSpend(db, held.hold);
  }
}

async function heldLinkGap(
  db: PgDriver,
  opts: LinkGapPullOptions,
  held: { hold?: string },
): Promise<LinkGapPullOutcome> {
  let chargedUsd = 0;
  let chargeRecorded = true;
  const meter = async (deltaUsd: number): Promise<BudgetedMeterResult | null> => {
    if (!(deltaUsd > 0)) return null;
    chargedUsd += deltaUsd;
    // 0265: the envelope is one vendor_calls row — the credit charge — before
    // the legacy figure lands on the run. The lane rides the batch's run type,
    // which is what the ledger has always named these weekly pulls.
    await recordVendorCall(db, {
      workspaceId: opts.workspaceId, vendor: 'dataforseo', feature: `run:${SEO_RANK_BATCH_RUN_TYPE}`, status: 'ok',
      costUsd: deltaUsd, costSource: 'vendor', meta: { lane: 'link_gap', runId: opts.runId, attempt: opts.attempt },
    });
    const result = await addRunCostWithinBudget(db, {
      runId: opts.runId,
      attempt: opts.attempt,
      workspaceId: opts.workspaceId,
      runDate: opts.runDate,
      deltaUsd,
      capUsd: opts.capUsd,
    });
    if (!result.landed) chargeRecorded = false;
    return result;
  };

  const stop = (status: LinkGapPullStatus, sentence: string): LinkGapPullOutcome => ({
    status,
    chargedUsd,
    chargeRecorded,
    sentence,
  });

  // 1. FREE, AND OURS: is a pull due at all? Same index, same clock, same
  //    reason — the vendor states no index date, so our newest row is it.
  const last = await latestLinkGapPull(db, opts.workspaceId);
  if (!backlinksDueOn({ lastTakenOn: last?.takenOn ?? null, runDate: opts.runDate })) {
    return stop(
      'not_due',
      `We last checked which sites link to your competitors and not to you on ${last!.takenOn}, ` +
        `and we check about every ${BACKLINKS_CADENCE_DAYS} days because that is roughly how ` +
        `often the provider's index moves. So we did not buy it again today.`,
    );
  }

  // 2. FREE, AND OURS: is there a question to ask? The gap is defined against
  //    rivals, so with none tracked there is nothing to intersect — and that is
  //    a real answer to give an owner, not an error and not an empty gap list.
  const competitors = await trackedCompetitorDomains(db, opts.workspaceId);
  if (competitors.length === 0) {
    return stop(
      'no_competitors',
      'We did not look for sites that link to your competitors and not to you, because no ' +
        'competitors are being tracked for this site yet. Add one and we will look on the next run.',
    );
  }

  // 3. FREE: balance and the vendor's own live price map.
  let account;
  try {
    account = await dataForSeoAccount();
  } catch (error) {
    const charged = refusalCostUsd(error);
    const refusalMeter = await meter(charged);
    if (refusalMeter && !refusalMeter.landed) {
      return stop(
        'metering_failure',
        competitorMeteringSentence({
          what: 'checking the search-data account before spending',
          chargedUsd: charged,
        }),
      );
    }
    return stop(
      scanFailureStatus(error),
      'We stopped before checking which sites link to your competitors: the search-data provider ' +
        'would not answer.' + chargedAnywayClause({ chargedUsd: charged }),
    );
  }

  const quote = linkGapPrice(account.price);
  if (!quote) {
    return stop(
      'contract_drift',
      'We stopped before checking which sites link to your competitors: the search-data provider ' +
        'no longer lists a price for that lookup.',
    );
  }

  // 4. THE CEILING GATE — CVL-86's cap, quoted against the row limit the
  //    request actually sends.
  const cap =
    opts.capUsd !== undefined
      ? { capUsd: opts.capUsd, isPlatformDefault: false }
      : await operatorCostCap(db, opts.workspaceId);
  const gate = budgetGate({
    usdMax: quote.usdMax,
    capUsd: cap.capUsd,
    daySpendUsd: await dailyOperatorSpend(db, opts.workspaceId, opts.runDate),
    balanceUsd: account.balanceUsd,
  });
  if (gate.action === 'abort') {
    return stop(
      'halted_budget',
      // CVL-446 #7: never a dollar cost, headroom, cap or balance in the sentence (they stay in the logs).
      gate.reason === 'ceiling'
        ? `Checking which sites link to your competitors would go past today's limit for paid search data, so we did not buy it. It comes back at midnight, site time.`
        : `Checking which sites link to your competitors could not be bought today: the search-data account is running low. Nothing was charged.`,
    );
  }

  // CVL-712: the platform day, after the site's own check: refused before the vendor when the quote would cross it.
  const platform = await holdPlatformSpend(db, opts.workspaceId, quote.usdMax);
  if (!platform.hold) return stop('halted_budget', spendBlockReason(platform.block ?? 'platform'));
  held.hold = platform.hold;

  // 5. THE ONE PAID CALL. One request covering up to twenty rivals, our site
  //    excluded (U6) — that is the whole reason seam 2 exists.
  const request = linkGapRequest(opts.targetDomain, competitors, { limit: LINK_GAP_ROW_LIMIT });
  let posted;
  try {
    posted = await dataForSeoPost<LinkGapResult>(BACKLINKS_DOMAIN_INTERSECTION_PATH, request.payload);
  } catch (error) {
    // LEDGER FIRST, from the refusal's own figure. A charge read and then
    // discarded because the request failed leaves money off the column CVL-86's
    // daily stop sums.
    const charged = refusalCostUsd(error);
    const refusalMeter = await meter(charged);
    if (refusalMeter && !refusalMeter.landed) {
      return stop(
        'metering_failure',
        competitorMeteringSentence({
          what: 'checking which sites link to your competitors',
          chargedUsd: charged,
        }),
      );
    }
    return stop(
      scanFailureStatus(error),
      'We could not check which sites link to your competitors today: the search-data provider ' +
        'would not answer.' + chargedAnywayClause({ chargedUsd: charged }),
    );
  }

  // 6. LEDGER FIRST, from the envelope and never the quote above.
  const postMeter = await meter(posted.costUsd);
  if (postMeter && !postMeter.landed) {
    return stop(
      'metering_failure',
      competitorMeteringSentence({
        what: 'checking which sites link to your competitors',
        chargedUsd: posted.costUsd,
      }),
    );
  }

  if (posted.failedTasks.length > 0) {
    // Manual §1's "#1 trap", and this endpoint is where it was MEASURED: a
    // 20000 envelope with the task refused inside it. Reading the envelope
    // alone would report this as "no sites link to your competitors".
    return stop(
      'failed',
      'The search-data provider would not run that lookup today, so we cannot tell you which ' +
        'sites link to your competitors and not to you.' +
        chargedAnywayClause({ chargedUsd: posted.costUsd }),
    );
  }

  // 7. THE ROW, THEN THE READ BACK. A pull row is written even when there are
  //    no gaps: "we asked and found none" and "we never asked" are opposite
  //    sentences, and only the row can tell them apart.
  const entries = readLinkGap(posted.results, request.targets, opts.targetDomain);
  await recordLinkGapPull(db, opts.workspaceId, opts.runDate, {
    tenantDomain: opts.targetDomain,
    competitors: [...request.targets.values()],
    dropped: request.dropped,
    entries,
    askedAs: LINK_GAP_ASKED_AS,
  });
  const stored = await latestLinkGapPull(db, opts.workspaceId);
  if (stored === null || stored.takenOn !== opts.runDate) {
    return stop(
      'failed',
      'We bought that lookup and could not save it, so there is nothing to show you for today.' +
        chargedAnywayClause({ chargedUsd: posted.costUsd }),
    );
  }

  // The count comes from the stored rows, not from `entries` — the difference
  // is the whole point of writing before speaking.
  const droppedClause =
    stored.dropped.length > 0
      ? ` The provider takes twenty sites in one lookup, so ${stored.dropped.length} of your ` +
        `competitors were left out of this one: ${stored.dropped.join(', ')}.`
      : '';
  const capped = postMeter?.halted
    ? ` That lookup used up today's limit for paid search data, so nothing more is bought for it today. ` +
      `It comes back at midnight, site time.` // CVL-446 #7: never the dollar cap
    : '';
  return {
    status: 'pulled',
    chargedUsd,
    chargeRecorded,
    sentence:
      `We looked at ${stored.competitors.length} of your competitors and found ` +
      `${stored.entries.length} site(s) linking to at least one of them and not to you, as of ` +
      `${stored.takenOn}.` +
      droppedClause +
      capped,
  };
}
