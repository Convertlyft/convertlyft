import {
  carriedOverRankIntents,
  dailyOperatorSpend,
  markRankIntentsMissing,
  rankIntentTag,
  readRankIntents,
  type OperatorRunOutcome,
  type PgDriver,
} from '@convertlyft/db';
import type { SerpQuote } from './dataforseo-rank';
import { POLL_MAX_ATTEMPTS, collectAll, type RankBatchTarget } from './dataforseo-rank-tasks';
import { tallyRankRows, type RankTally } from './dataforseo-rank-collect';
import {
  RUN_OUTCOME_OF,
  batchSentence,
  outcomeTail,
  type RankBatchStatus,
} from './dataforseo-rank-preflight';

/**
 * CVL-96 S8b — HOW A RANK RUN ENDS, whichever way it ended.
 *
 * Split from the runner (`dataforseo-rank-batch.ts`) because the two have
 * opposite subjects: the runner decides what to spend, and this decides what
 * may be said afterwards. Every exit — the pre-flight refusal, the mid-batch
 * halt, the contract page, and the run that simply worked — comes through
 * here, and it READS THE DATABASE. What the runner remembers is not evidence:
 * if a status write were lost, a tally over an in-memory array would still
 * hand back a tidy set of positions that nothing persisted.
 */

/** The three buckets and the unknown-post count come from `tallyRankRows`,
 *  which reads them off the database rather than off the runner. */
export interface RankBatchOutcome extends RankTally {
  status: RankBatchStatus;
  /** What CVL-86's run row must be finished with. */
  outcome: OperatorRunOutcome;
  /**
   * True only when every keyword resolved to a real observation. A caller
   * that renders positions while this is false is showing our own failure as
   * the tenant's standing — this is `isCompleteBatch`'s rule carried up to
   * the level an owner reads.
   */
  complete: boolean;
  quote: SerpQuote;
  /**
   * The day's keyword count at this depth, off `seo_rank_intents`. It travels
   * because the competitor report needs it and is no longer composed here: a
   * keyword that went unmeasured has to count as one we did not look at for a
   * competitor either, rather than one they were absent from.
   */
  totalKeywords: number;
  /** Summed from task_post envelopes, this invocation only. */
  costUsd: number;
  /**
   * What the tenant's whole day had cost WHEN THIS HALF FINISHED, from
   * operator_runs.cost_usd. It is not put in a sentence here: the competitor
   * scan spends after this returns, so this read is a fact about a moment and
   * the owner is owed a fact about the day. `dayTotalSentence` states that one,
   * from its own read, after everything has spent.
   */
  dayCostUsd: number;
  /**
   * FALSE WHEN THIS HALF PAID AND NO ROW HOLDS IT. `addRunCostWithinBudget`
   * fences its UPDATE on (status running, attempt), so a run superseded,
   * finished or reclaimed mid-spend takes NO charge: the money left the
   * account and `operator_runs.cost_usd` is short by exactly that amount.
   *
   * IT TRAVELS BECAUSE THE DAY'S LABEL DEPENDS ON IT, AND IT DID NOT. A blind
   * critic (2026-08-18, F1) delivered a summary carrying "The $0.0024 it
   * charged reached no record of ours, so this site's spend for today reads
   * lower than it really is" and then "Everything we ran for this site today
   * has cost $0.40 so far, as the providers billed it" — one paragraph, and
   * the providers had billed $0.4024. `dayTotalSentence` computed its floor
   * from the competitor scan's `chargeRecorded` alone, and this half had no
   * flag to offer it, though its own doc-comment already named "a charge the
   * attempt fence refused to record" as a floor condition. All three halves
   * carry the field now and the runner reads all three.
   */
  chargeRecorded: boolean;
  sentence: string;
}

/**
 * What the runner carries into the ending: everything it learned that the
 * database cannot be asked for — and NOTHING ELSE. `refused` and
 * `unbilledRecovered` used to travel here as counters, which made them the
 * only two figures in the owner's sentence that were the runner's memory
 * rather than the day's rows. Both are row state now and are read below.
 */
export interface RankRunState {
  status: RankBatchStatus;
  /** Why it stopped, composed tail-free by `stopSentence` /
   *  `meteringStopSentence` / the pre-flight. Ignored when the status is
   *  `ran`, which speaks for itself through `batchSentence`. */
  reason: string;
  quote: SerpQuote;
  costUsd: number;
  /** False when any meter this run made was refused by the attempt fence —
   *  see `RankBatchOutcome.chargeRecorded`, which this becomes. */
  chargeRecorded: boolean;
  /**
   * False when the free PRE-FLIGHT could not reach the vendor — the one state
   * in which collection is not merely free but pointless.
   *
   * The name says pre-flight because that is all it covers, and a wider name
   * would read as a guarantee it does not make: a `task_post` that failed on a
   * gateway 502 leaves this true and the carryover sweep still runs. That
   * sweep is free and bounded (200 `task_get`s, three attempts each), so it is
   * waste rather than a wrong answer — but it is the pre-flight's verdict
   * being read, not the vendor's reachability.
   */
  preflightReachedVendor: boolean;
}

export async function settleAndReport(
  db: PgDriver,
  target: RankBatchTarget & { runDate: string; keywords: readonly string[] },
  depth: number,
  state: RankRunState,
  sleep: (ms: number) => Promise<void>,
): Promise<RankBatchOutcome> {
  // CVL-998: THIS PASS'S ROWS, BY TAG. The day's rows at this depth also hold other markets' and any Check now's,
  // in flight under another flow: collected here they were graded against this market's locale and filed missing,
  // and the end-of-pass write below marked them missing too. Their own flow settles them (the 5-minute job, once this
  // pass ends). The tags are exactly what openRankIntents opened for this pass, new day or resumed. The rest: CVL-999.
  const mine = new Set(
    target.keywords.map((keyword) => rankIntentTag({ ...target, keyword, depth, runDate: target.runDate })),
  );
  const ownRows = async () =>
    (await readRankIntents(db, target.workspaceId, target.runDate, depth)).filter((row) => mine.has(row.tag));
  // COLLECT WHAT WAS ALREADY PAID FOR, even when the batch is stopping, AND
  // WAIT FOR IT LIKE ANY OTHER RUN. `task_get` is free, and reporting a
  // keyword as "we could not measure this" when the vendor already ran it and
  // charged for it would throw away the owner's money to make our own
  // bookkeeping tidier — which is exactly what a stop path handed zero polls
  // did. Tasks bought seconds ago are still in the queue (~5 min average,
  // manual §4), so one immediate `task_get` answers 40602 for every one of
  // them and the whole chunk lands `missing`. The poll budget is therefore
  // the same on every path; the loop is a no-op when nothing is outstanding,
  // so a run that bought nothing still returns at once.
  //
  // There are two exceptions. Contract drift: the endpoint's shape is in
  // doubt, so we stop calling it and page a human instead. And a pre-flight
  // that could not reach the vendor at all — free is not the same as useful,
  // and the carryover sweep alone is up to 200 `task_get`s, each through
  // `withRetry`'s three attempts, every one of them failing for the reason the
  // pre-flight has already named in the sentence this run will return.
  if (state.preflightReachedVendor && state.status !== 'contract_drift') {
    await collectAll(
      db,
      target,
      depth,
      await ownRows(),
      sleep,
      POLL_MAX_ATTEMPTS,
    );
    // AND THE PAID IDS EARLIER DAYS LEFT BEHIND. A run that ended `ran` with
    // keywords still in the queue marked them `missing` and finished
    // `published`, which is TERMINAL — nothing re-claims it, and tomorrow's
    // run reads only tomorrow's `run_date`. The ids were free to fetch for
    // another 29 days and nothing ever did. ZERO POLLS on purpose: these
    // tasks are days old, so they are finished or they never will be, and a
    // run must not hold the ready-list open for an hour on their account.
    const carried = await carriedOverRankIntents(db, {
      workspaceId: target.workspaceId,
      beforeRunDate: target.runDate,
      depth,
      locationCode: target.locationCode,
      languageCode: target.languageCode,
      device: target.device,
      // Graded against the domain the row was BOUGHT for. `seo_rank_targets`
      // holds one domain per workspace and overwrites it, so a row up to 29
      // days old was otherwise scored against whatever the tenant tracks
      // today — "not seen in the top 20" about a site nobody looked for.
      targetDomain: target.targetDomain,
    });
    if (carried.length > 0) await collectAll(db, target, depth, carried, sleep, 0);
  }

  // Anything still `pending` or `posted` once collection has had its turn
  // went unmeasured TODAY, and the row says so — including on a batch that
  // otherwise ran fine. It keeps its task id, so a later run collects it for
  // free through `carriedOverRankIntents` above; what it must not keep is a
  // status that reads like an observation nobody made.
  //
  // BOTH CALLS ARE DEPTH-SCOPED, like `openRankIntents`: manual §5(a) refuses
  // to compare observations taken at different depths, and "N of TOTAL
  // keywords are showing in the top 20" is that comparison written as one
  // owner sentence the moment a tenant's depth changes inside a day.
  await markRankIntentsMissing(db, target.workspaceId, target.runDate, depth, [...mine]);
  const rows = await ownRows();
  const dayCostUsd = await dailyOperatorSpend(db, target.workspaceId, target.runDate);
  const tally = tallyRankRows(rows);
  const { ranked, notSeen, unmeasured } = tally;
  const buckets = {
    ranked: ranked.length,
    notSeen: notSeen.length,
    unmeasured: unmeasured.length,
    depth,
  };
  // THE COMPETITOR HALF IS NOT COMPOSED HERE, AND THAT IS THE SAME RULE THE
  // MONEY FOLLOWS.
  //
  // It used to be, right here, and it was read too early for exactly the reason
  // the day's total was: the competitor scan runs AFTER this returns, and its
  // `recordCompetitorSuggestions` upsert overwrites `labs_avg_position`,
  // `labs_etv` and `labs_updated_at` on every row it names — promoted ones
  // included, since `tier` is the only column that upsert leaves alone. So on
  // the one day in seven the scan is due, a report composed here narrated a Labs
  // row this same run then replaced, and the delivered paragraph carried two
  // dates for one vendor database and withheld a figure because of an age no row
  // held any more.
  //
  // The rule is the one `dayTotalSentence` already obeys: a claim is composed
  // from a read that nothing after it can falsify. `rankBatchRunner` composes
  // this one, after both halves have written. Collection order still matters and
  // is still satisfied there — the sightings are written by `collectAll` above,
  // so a report composed after the whole run is after them too.
  return {
    ...tally,
    totalKeywords: rows.length,
    status: state.status,
    outcome: RUN_OUTCOME_OF[state.status],
    complete: state.status === 'ran' && unmeasured.length === 0 && rows.length > 0,
    quote: state.quote,
    costUsd: state.costUsd,
    dayCostUsd,
    chargeRecorded: state.chargeRecorded,
    sentence:
      state.status === 'ran'
        ? batchSentence({
            ...buckets,
            total: rows.length,
            unbilledRecovered: tally.unbilledRecovered,
            unknownPosts: tally.unknownPosts,
            refused: tally.refused,
            refusedRetryable: tally.refusedRetryable,
            refusedCharged: tally.refusedCharged,
            refusedChargedUsd: tally.refusedChargedUsd,
            refusedUnpriced: tally.refusedUnpriced,
          })
        : // The reason it stopped, and then what the day actually holds. The
          // second half is the half a stop cannot know: free collection runs
          // on every path above, so a resumed run that refused to buy the
          // last twenty keywords still comes out of here holding a hundred.
          `${state.reason} ${outcomeTail(buckets)}`,
  };
}
