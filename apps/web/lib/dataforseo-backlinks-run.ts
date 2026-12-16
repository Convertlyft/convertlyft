import {
  SEO_RANK_BATCH_RUN_TYPE,
  addRunCostWithinBudget,
  dailyOperatorSpend,
  latestBacklinkSnapshot,
  operatorCostCap,
  previousBacklinkSnapshot,
  recordBacklinkSnapshot,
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
import {
  chargedAnywayClause,
  competitorMeteringSentence,
} from './dataforseo-competitors';
import {
  refusalCostUsd,
  scanFailureStatus,
  type CompetitorScanFailure,
} from './dataforseo-competitors-refusal';
import {
  BACKLINKS_CADENCE_DAYS,
  BACKLINKS_SUMMARY_PATH,
  backlinkDelta,
  backlinkSentence,
  backlinkStopSentence,
  backlinksDueOn,
  backlinksSummaryPrice,
  readBacklinkSummary,
} from './dataforseo-backlinks';

/**
 * CVL-96 S8b seam 4 — BUYING THE OFF-SITE PROFILE, once a month, because that
 * is how often the index behind it moves.
 *
 * The order is the manual's ceiling procedure (§3), with the free step first:
 *
 *   our own last pull → is it even due? → free pre-flight → price map
 *   → ceiling gate → one paid POST → meter the envelope → persist → read back
 *
 * THE FIRST STEP COSTS NOTHING AND IS THE WHOLE POINT OF THE SEAM. Unlike Labs,
 * the backlinks index publishes no status endpoint — MEASURED 2026-08-18: the
 * reply carries no `last_updated_time`, no crawl date, and there is no
 * `/backlinks/status` to ask. So "has it moved?" cannot be asked of the vendor
 * at all, and the cadence is enforced against OUR OWN newest row instead. The
 * manual and the ticket agree on why: a weekly pull "returns unchanged data
 * three weeks in four, and reporting 'no new referring domains' as a finding is
 * noise dressed as insight."
 *
 * THAT RULE IS ENFORCED TWICE, ON PURPOSE. Once here, deciding whether to
 * spend; and again in `backlinkDelta`, deciding whether two rows may be
 * subtracted. They are not the same guard: a re-attempt of the same run, or a
 * pull forced by any future caller, reaches the second without passing the
 * first — and the honesty rule is about the SENTENCE, not about the purchase.
 *
 * WHAT THIS FILE MAY SAY ABOUT MONEY IS THIS CALL'S OWN CHARGE, AND NOT THE
 * DAY'S. The day belongs to the day: `dayTotalSentence`
 * (`dataforseo-rank-run.ts`) states it once, from a read taken after every half
 * of a run has finished spending. Two halves each reading `dailyOperatorSpend`
 * and each narrating it is the defect that put two different day totals in one
 * delivered paragraph, and this seam is a third half.
 *
 * Spend meters through CVL-86 like everything else: `operator_runs.cost_usd`
 * via `addRunCostWithinBudget`, under the tenant's own
 * `operator_daily_cost_cap_usd`. No second ceiling and no second ledger.
 *
 * THE REFUSAL LADDER IS SEAM 2'S, IMPORTED RATHER THAN RE-SPELLED — BUT NOT
 * ITS WORDS.
 *
 * `scanFailureStatus` and `refusalCostUsd` classify a DataForSEO refusal and
 * read its price; neither says anything to an owner, so both are imported. A
 * second vocabulary for "the account stopped serving us" is how two parts of
 * one system end up disagreeing about whether a tenant was halted.
 * `competitorMeteringSentence` and `chargedAnywayClause` do emit words, and
 * both take the call's own description as an argument, so they carry nothing
 * about competitors either.
 *
 * `competitorStopSentence` is the one that does NOT, and this file used to
 * import it on a header comment claiming otherwise. It takes only a status and
 * hardcodes competitor wording, so a `40210` here delivered "we did not look up
 * who else ranks for this site today" — inside the same paragraph as a
 * successful competitor scan's own report, because both halves run on the same
 * weekly slot. The owner read a run that reported its competitors and then
 * denied looking for them, and never heard about the backlink profile that
 * actually failed. `backlinkStopSentence` says this call's own words.
 */

export type BacklinkPullStatus =
  | 'pulled'
  | 'not_due'
  | 'halted_budget'
  | CompetitorScanFailure;

export interface BacklinkPullOutcome {
  status: BacklinkPullStatus;
  /** What the ENVELOPES said they charged, summed over this pull. The vendor's
   *  statement of the bill and nothing more. */
  chargedUsd: number;
  /** Whether every one of those charges reached `operator_runs.cost_usd`.
   *  False is a metering hole, not a free call. */
  chargeRecorded: boolean;
  sentence: string;
}

export interface BacklinkPullOptions {
  workspaceId: string;
  runDate: string;
  runId: string;
  attempt: number;
  targetDomain: string;
  capUsd?: number;
}

/** What the vendor puts in `result[0]`. Read through `readBacklinkSummary`,
 *  which asserts the target echo and fails closed on the two counts a sentence
 *  is built from. */
type BacklinkSummaryResult = Record<string, unknown>;

/** CVL-712: its one paid call holds its quote on the platform day (0539) from after its site check until its bill is
 *  metered, and lets go however it ends. */
export async function refreshBacklinkProfile(
  db: PgDriver,
  opts: BacklinkPullOptions,
): Promise<BacklinkPullOutcome> {
  const held: { hold?: string } = {};
  try {
    return await heldBacklinkPull(db, opts, held);
  } finally {
    await releasePlatformSpend(db, held.hold);
  }
}

async function heldBacklinkPull(
  db: PgDriver,
  opts: BacklinkPullOptions,
  held: { hold?: string },
): Promise<BacklinkPullOutcome> {
  // THE ONE DOOR EVERY CHARGE GOES THROUGH, and the one place the meter's own
  // answer is read. `landed` false means the attempt fence refused the UPDATE:
  // the money is gone and no row holds it.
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
      costUsd: deltaUsd, costSource: 'vendor', meta: { lane: 'backlinks', runId: opts.runId, attempt: opts.attempt },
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

  const stop = (status: BacklinkPullStatus, sentence: string): BacklinkPullOutcome => ({
    status,
    chargedUsd,
    chargeRecorded,
    sentence,
  });

  // 1. FREE, AND OURS: is a pull due at all? The vendor cannot be asked how old
  //    its index is, so our own newest row is the only clock there is.
  const last = await latestBacklinkSnapshot(db, opts.workspaceId);
  if (!backlinksDueOn({ lastTakenOn: last?.takenOn ?? null, runDate: opts.runDate })) {
    // NO FINDING HERE, and that is the ticket's own instruction. The honest
    // content of "we did not buy today" is what we already hold and when it was
    // taken — not a claim that nothing changed, which is precisely what nobody
    // looked to establish.
    return stop(
      'not_due',
      `We last looked at the links pointing to this site on ${last!.takenOn} and we look about ` +
        `every ${BACKLINKS_CADENCE_DAYS} days, because that is roughly how often the provider's ` +
        `index moves. So we did not buy it again today.`,
    );
  }

  // 2. FREE: balance and the vendor's own live price map (manual §3.1).
  let account;
  try {
    account = await dataForSeoAccount();
  } catch (error) {
    // Bound and classified, not exempted for being "the free call": a charge
    // read out of the error rather than out of a claim about which calls can
    // charge is the discipline seam 2 paid three rounds for.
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
    const failure = scanFailureStatus(error);
    return stop(
      failure,
      backlinkStopSentence(failure) + chargedAnywayClause({ chargedUsd: charged }),
    );
  }

  const quote = backlinksSummaryPrice(account.price);
  if (!quote) {
    // The manual's ladder: a path missing from the price map is contract drift,
    // paged across every tenant — never a reason to spend at a number we pinned
    // once and did not re-check. That matters more on this endpoint than any
    // other, because its published rate had gone unverified against the live
    // map until this seam checked it.
    return stop(
      'contract_drift',
      'We stopped before looking at the links pointing to this site: the search-data provider no ' +
        'longer lists a price for that lookup.',
    );
  }

  // 3. THE CEILING GATE — CVL-86's cap, the same arithmetic as the other two
  //    callers, in this seam's own words.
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
        ? `Looking at the links pointing to this site would go past today's limit for paid search data, so we did not buy it. It comes back at midnight, site time.`
        : `Looking at the links pointing to this site could not be bought today: the search-data account is running low. Nothing was charged.`,
    );
  }

  // CVL-712: the platform day, after the site's own check: refused before the vendor when the quote would cross it.
  const platform = await holdPlatformSpend(db, opts.workspaceId, quote.usdMax);
  if (!platform.hold) return stop('halted_budget', spendBlockReason(platform.block ?? 'platform'));
  held.hold = platform.hold;

  // 4. THE ONE PAID CALL. One target, so one request and one result row.
  let posted;
  try {
    posted = await dataForSeoPost<BacklinkSummaryResult>(BACKLINKS_SUMMARY_PATH, [
      { target: opts.targetDomain, internal_list_limit: 1, backlinks_status_type: 'live' },
    ]);
  } catch (error) {
    // LEDGER FIRST, from the refusal's own figure — §3.4's order. A charge read
    // and then discarded because the request failed leaves money off the column
    // CVL-86's daily stop sums.
    const charged = refusalCostUsd(error);
    const refusalMeter = await meter(charged);
    if (refusalMeter && !refusalMeter.landed) {
      return stop(
        'metering_failure',
        competitorMeteringSentence({
          what: 'looking at the links pointing to this site',
          chargedUsd: charged,
        }),
      );
    }
    const failure = scanFailureStatus(error);
    return stop(
      failure,
      backlinkStopSentence(failure) + chargedAnywayClause({ chargedUsd: charged }),
    );
  }

  // 5. LEDGER FIRST, from the envelope and never the quote above. The quote was
  //    a prediction; this is the bill — and the meter's answer decides whether
  //    the bill is on the books at all.
  const postMeter = await meter(posted.costUsd);
  if (postMeter && !postMeter.landed) {
    return stop(
      'metering_failure',
      competitorMeteringSentence({
        what: 'looking at the links pointing to this site',
        chargedUsd: posted.costUsd,
      }),
    );
  }

  if (posted.failedTasks.length > 0) {
    // Manual §1's "#1 trap": a 20000 envelope with the task refused inside it.
    return stop(
      'failed',
      'The search-data provider would not run that lookup for this site today, so we cannot show ' +
        'you the links pointing to it.' + chargedAnywayClause({ chargedUsd: posted.costUsd }),
    );
  }

  const counts = readBacklinkSummary(posted.results[0] ?? null, opts.targetDomain);
  if (counts === null) {
    // §5(b), and the fail-closed counts. A reply about another site, or one
    // that will not say how many links it found, is not evidence about this
    // site — and a zero substituted for either would tell an owner nobody
    // links to them.
    return stop(
      'failed',
      'That lookup came back about a different site, or without the counts we asked for, so we ' +
        'did not use it.' + chargedAnywayClause({ chargedUsd: posted.costUsd }),
    );
  }

  // 6. THE ROW, THEN THE READ BACK. What is written and what is narrated are
  //    two SELECTs apart on purpose: the sentence below is composed from rows,
  //    not from `counts`, which is what the runner happens to be holding. A
  //    write that did not land must not be reported as a profile the owner has.
  const previous = await previousBacklinkSnapshot(db, opts.workspaceId, opts.runDate);
  await recordBacklinkSnapshot(db, opts.workspaceId, opts.runDate, counts);
  const stored = await latestBacklinkSnapshot(db, opts.workspaceId);
  if (stored === null || stored.takenOn !== opts.runDate) {
    return stop(
      'failed',
      'We bought the links pointing to this site and could not save them, so there is nothing to ' +
        'show you for today.' + chargedAnywayClause({ chargedUsd: posted.costUsd }),
    );
  }

  // CVL-86's stop, crossed BY THIS CALL and said out loud. The row stays: the
  // money is spent and throwing away what it bought would not give it back.
  const capped = postMeter?.halted
    ? ` That lookup used up today's limit for paid search data, so nothing more is bought for it today. ` +
      `It comes back at midnight, site time.` // CVL-446 #7: never the dollar cap
    : '';
  return {
    status: 'pulled',
    chargedUsd,
    chargeRecorded,
    sentence:
      backlinkSentence({
        counts: stored,
        delta: backlinkDelta(stored, previous),
        takenOn: stored.takenOn,
        first: previous === null,
      }) + capped,
  };
}
