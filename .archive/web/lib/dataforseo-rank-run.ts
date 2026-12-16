import 'server-only';
import {
  SEO_RANK_BATCH_RUN_TYPE,
  dailyOperatorSpend,
  rankTargets,
  type ClaimedRunInfo,
  type PgDriver,
  type RunnerResult,
} from '@convertlyft/db';
import { runRankBatch } from './dataforseo-rank-batch';
import { usd } from './dataforseo-rank-preflight';
import { competitorReport, secondaryDueOn } from './dataforseo-competitors-report';
import { refreshCompetitorSuggestions } from './dataforseo-competitors-run';
import { refreshBacklinkProfile } from './dataforseo-backlinks-run';
import { refreshLinkGap } from './dataforseo-link-gap-run';

/**
 * THE DAY'S TOTAL, SAID ONCE, BY THE ONLY THING THAT SPEAKS AFTER EVERY HALF
 * HAS SPENT.
 *
 * Both halves of a rank run used to state it, each from its own
 * `dailyOperatorSpend` SELECT. The batch's was taken inside `runRankBatch`,
 * BEFORE the competitor scan spends; on the one day in seven the scan is due,
 * that read was invalidated by this same function's later spending and was
 * re-stated anyway. One delivered summary carried "$0.0024 ... as the providers
 * billed it" and "$0.0168 ... as the providers billed it" — two numbers, both
 * claiming to be the whole day, both claiming the provider's authority.
 *
 * The day's total is a property of the DAY, not of either half. So neither half
 * states it, and this does, from a read taken after both have returned.
 *
 * ONE RENDERER, BECAUSE IT IS ONE QUANTITY. `usd` grows decimals until the
 * printed figure IS the figure — a real $0.2544 day reached one paragraph as
 * "$0.24" from one half and "$0.2544" from the other. A total an owner cannot
 * multiply out is a price they stop believing, so the day is rendered at the
 * precision it was billed at.
 *
 * SILENT ON A DAY THAT COST NOTHING. A paragraph that stops to say the day has
 * cost $0.00 so far is a figure about nothing — the stop sentence beside it has
 * already said we did not buy.
 */
export function dayTotalSentence(input: {
  /** `dailyOperatorSpend` over `operator_runs`, read after ALL spending. */
  dayCostUsd: number;
  /**
   * True when a half knows the ledger is short: an unbilled recovery (a task
   * the vendor created and billed whose acknowledgement never reached us), or a
   * charge the attempt fence refused to record. Either way the figure is a
   * FLOOR, and "as the providers billed it" is then a label it has not earned.
   */
  floor: boolean;
}): string {
  if (!(input.dayCostUsd > 0)) return '';
  return input.floor
    ? `Everything we did see billed for this site today comes to ${usd(input.dayCostUsd)}.`
    : // The appositive both halves used to carry — "this position check and
      // anything else that ran today" — was there to disclaim being about the
      // half that said it. Said by neither half, the subject already is the
      // day, and repeating "today" three times in one clause was the cost of
      // the disclaimer.
      `Everything we ran for this site today has cost ${usd(input.dayCostUsd)} so far, ` +
      `as the providers billed it.`;
}

/**
 * CVL-96 S8b — THE CALLER, and the whole of the adapter between CVL-86's run
 * loop and the rank batch.
 *
 * Split from `dataforseo-rank-batch.ts` because it is a different job: the
 * batch decides what to spend and what may honestly be said, and this decides
 * nothing at all — it reads the tenant's tracked keywords and translates one
 * `RankBatchOutcome` into the two fields `workerSweep` writes back.
 *
 * `workerSweep` claims the day's `seo_rank_batch` row and hands it here,
 * exactly as it hands a digest run to the operator runner — so the batch has
 * a run row, an attempt fence, the dead-man's cover and the budget stop, and
 * it is reachable by the same door (`POST /api/operator/run`) as every other
 * run class. The window it fires in is the tenant's staggered one, registered
 * in `tenant_schedules` by `setRankTargets`.
 */
export function rankBatchRunner(
  db: PgDriver,
  sleep?: (ms: number) => Promise<void>,
): (run: ClaimedRunInfo) => Promise<RunnerResult> {
  return async (run) => {
    if (run.run_type !== SEO_RANK_BATCH_RUN_TYPE) {
      return { outcome: 'failed', error: `not a rank batch run: ${run.run_type}` };
    }
    const targets = await rankTargets(db, run.workspace_id);
    if (!targets || targets.keywords.length === 0) {
      // Nothing tracked is a real state, not a fault of the tenant's site.
      //
      // This used to say that nothing in production wrote `seo_rank_targets`
      // and that the depth setting would one day call `setRankTargets`. The
      // setting shipped and did NOT call it — it only ever UPDATEd a row
      // nothing created — so the comment stayed true about the table and went
      // false about the plan, and a blind critic found the table still had no
      // writer (2026-08-18, F3). `POST /api/seo/rank-depth` is that writer
      // now, driven by the start form on the settings page.
      //
      // Landing here is therefore a real state again rather than the only
      // state: a workspace whose owner has not started tracking yet. The
      // runner refuses loudly and spends nothing rather than inventing a
      // keyword list, which is the point.
      return { outcome: 'failed', error: 'no tracked keywords configured for this workspace' };
    }
    const out = await runRankBatch(db, {
      workspaceId: run.workspace_id,
      runDate: run.run_date,
      runId: run.id,
      attempt: run.attempt,
      targetDomain: targets.targetDomain,
      depth: targets.depth,
      keywords: targets.keywords,
      locationCode: targets.locationCode,
      languageCode: targets.languageCode,
      device: targets.device,
      sleep,
    });

    // SEAM 2's SUGGESTION REFRESH, AND THE WHOLE OF WHAT SCHEDULES IT.
    //
    // WEEKLY, ON THIS TENANT'S OWN SLOT, because the Labs database refreshes
    // weekly (LABS_STALE_AFTER_DAYS) and a daily lookup buys an identical
    // answer six days in seven. `secondaryDueOn` is the slot the weekly
    // competitor REPORT already runs on — one derivation, one day, spread
    // across the week by workspace id — so the tenant's suggestions are
    // refreshed on the same day their weekly competitor line is printed.
    //
    // AFTER THE BATCH, not before: the scan's budget gate reads
    // `dailyOperatorSpend`, and running it first would let it spend against
    // headroom the batch is about to take.
    //
    // ONLY ON A DAY THAT RAN. A batch that hit contract drift, a metering
    // failure or the daily stop has already decided we do not buy more today,
    // and buying a Labs lookup on top of that decision would be this file
    // overruling it.
    //
    // ponytail: this makes a SECOND `appendix/user_data` pre-flight for this
    // tenant on that one day, and the manual §3.6 caps that endpoint at 6
    // requests per minute ACCOUNT-WIDE. One tenant in seven per night, after
    // their batch rather than beside it, is ~14% more calls on an endpoint the
    // batch already staggers by `rankBatchWindow`. The upgrade path, if the
    // platform ever runs enough tenants for that to bite, is one shared
    // pre-flight per tenant run handed to both callers — not a second budget.
    const scan =
      out.status === 'ran' && secondaryDueOn(run.workspace_id, run.run_date)
        ? await refreshCompetitorSuggestions(db, {
            workspaceId: run.workspace_id,
            runDate: run.run_date,
            runId: run.id,
            attempt: run.attempt,
            targetDomain: targets.targetDomain,
            locationCode: targets.locationCode,
            languageCode: targets.languageCode,
          })
        : null;
    // SEAM 4's THIRD HALF, ON THE TENANT'S OWN WEEKLY SLOT AND THEN ON THE
    // INDEX'S OWN MONTH.
    //
    // TWO GATES, BECAUSE THEY ANSWER TWO QUESTIONS. `secondaryDueOn` is how
    // often we may LOOK — the same weekly slot the competitor scan rides, so
    // this adds no new run type, no new cron entry and no new scheduler — and
    // `refreshBacklinkProfile`'s own cadence gate is how often the vendor's
    // index has anything new to show (28 days). Without the first, a pull that
    // stops before writing a row is due again tomorrow and its clause repeats
    // daily, which is the ticket's own "noise dressed as insight" one level up.
    //
    // ONLY ON A DAY THAT RAN, for the reason the scan is: a batch that hit
    // contract drift, a metering failure or the daily stop has already decided
    // we do not buy more today, and buying on top of that decision would be
    // this file overruling it.
    const backlinks =
      out.status === 'ran' && secondaryDueOn(run.workspace_id, run.run_date)
        ? await refreshBacklinkProfile(db, {
            workspaceId: run.workspace_id,
            runDate: run.run_date,
            runId: run.id,
            attempt: run.attempt,
            targetDomain: targets.targetDomain,
          })
        : null;
    // CVL-264 — THE FOURTH HALF, ON THE SAME WEEKLY SLOT AND THE SAME INDEX
    // MONTH as the third. `refreshLinkGap` reads the vendor's backlinks index
    // exactly as `refreshBacklinkProfile` does, so it rides `secondaryDueOn`
    // and its own `backlinksDueOn` gate rather than adding a run type, a cron
    // entry or a second cadence constant.
    //
    // AFTER the backlink pull, never beside it: both spend under one daily
    // ceiling, and `budgetGate` reads `dailyOperatorSpend` — so the order is
    // what makes the second one see the first one's money. Run concurrently,
    // both would gate against the same pre-spend total and could cross the cap
    // together.
    const linkGap =
      out.status === 'ran' && secondaryDueOn(run.workspace_id, run.run_date)
        ? await refreshLinkGap(db, {
            workspaceId: run.workspace_id,
            runDate: run.run_date,
            runId: run.id,
            attempt: run.attempt,
            targetDomain: targets.targetDomain,
          })
        : null;
    // A charge that reached no row is not a run that worked, whichever half of
    // it spent the money — the day's spend reads short and CVL-86's stop is
    // blind by that amount, which is the state seam 1 ends `failed` for.
    //
    // ALL THREE HALVES, AND THE BATCH'S WAS THE ONE MISSING. This read the
    // scan's flag alone, so a run whose BATCH was fenced mid-spend delivered
    // "the $0.0024 it charged reached no record of ours" and, in the same
    // paragraph, a day total closing "as the providers billed it". Named by a
    // blind critic on 2026-08-18 (F1); `278-backlinks-in-the-run.test.ts` is
    // the fixture that reaches the branch, which nothing did before (F2).
    //
    // AND `metering_failure` IS ONE OF THEM, WHICH `chargeRecorded` ALONE DOES
    // NOT CATCH. A `DataForSeoMeteringError` — a 20000 envelope whose `cost` is
    // not a number — carries no readable figure, so `refusalCostUsd` returns 0,
    // the meter is never called, and `chargeRecorded` stays true. The money may
    // well have been spent; what we cannot do is say how much. A blind critic
    // (2026-08-18, F5) found a summary carrying "the provider's reply did not
    // say what that call cost, so we stopped rather than record a spend we
    // cannot read" and, in the next clause, the day's figure closing "as the
    // providers billed it" — with the run's own outcome `published`. An
    // unreadable charge is exactly what a FLOOR is for.
    const halfFailedToMeter = (half: { status: string; chargeRecorded: boolean } | null): boolean =>
      half !== null && (!half.chargeRecorded || half.status === 'metering_failure');
    const meteringHole =
      !out.chargeRecorded ||
      out.status === 'metering_failure' ||
      halfFailedToMeter(scan) ||
      halfFailedToMeter(backlinks) ||
      halfFailedToMeter(linkGap);
    // AFTER ALL THREE HALVES, AND THAT IS THE WHOLE POINT OF THE EXTRA SELECT.
    // Each half's own read was correct when it was taken and stale by the time
    // it was delivered; this one cannot be, because nothing after it spends.
    const dayTotal = dayTotalSentence({
      dayCostUsd: await dailyOperatorSpend(db, run.workspace_id, run.run_date),
      floor: out.unbilledRecovered > 0 || meteringHole,
    });

    // THE COMPETITOR EVIDENCE, ON THE SAME CONTRACT AS THE MONEY: composed from
    // a read nothing after it can falsify.
    //
    // `settleAndReport` used to compose it, inside `runRankBatch` and therefore
    // BEFORE the scan above — and the scan's `recordCompetitorSuggestions` is an
    // upsert that overwrites `labs_avg_position`, `labs_etv` and
    // `labs_updated_at` on the rows it names, promoted ones included. So the
    // delivered paragraph stated a Labs figure and a Labs date this same run had
    // already replaced, and withheld the figure as too old on the strength of a
    // date the run itself had deleted. One vendor database, two dates, in one
    // paragraph.
    //
    // The sightings this reads were written by the batch's own collection, which
    // is further up still, so composing here satisfies that ordering too.
    const competitors = await competitorReport(db, {
      workspaceId: run.workspace_id,
      runDate: run.run_date,
      depth: targets.depth,
      totalKeywords: out.totalKeywords,
      nowIso: new Date().toISOString(),
    });
    // ONE ANSWER TO "DO I HAVE COMPETITORS?". The report's empty state exists so
    // silence is not read as "nobody is beating you" — and when the scan has just
    // spoken there is no silence, only a second voice. The scan counts every row
    // it holds and the report counts the promoted ones, so a tenant with a fresh
    // suggestion and nothing promoted was told "We now hold 1 competitor for this
    // site … Nothing is tracked until you promote it" AND "No competitors are
    // being tracked for this site yet. Promote one …" — a contradiction to read,
    // and the same instruction twice.
    //
    // `refreshed` AND NOTHING ELSE: it is the only scan status whose sentence
    // both counts the list and states the promotion rule. `unchanged` and every
    // stop say neither, so under those the empty state is the only thing that
    // would speak about competitors at all, and it speaks.
    const competitorPart =
      competitors.lines.length > 0 ||
      competitors.heldUntilWeekly > 0 ||
      scan?.status !== 'refreshed'
        ? competitors.sentence
        : '';
    // WHICH HALF'S SENTENCE NAMES THE HOLE. The batch's already travels as
    // `out.sentence`, so it is only the two later halves that need naming
    // here — and each is checked for its own flag rather than the first
    // non-null being assumed to be the one that failed.
    const holeSentence = halfFailedToMeter(scan)
      ? scan!.sentence
      : halfFailedToMeter(backlinks)
        ? backlinks!.sentence
        : // CVL-264 — the fourth half spends under the same ceiling, so it can
          // be the one that leaves the ledger short.
          halfFailedToMeter(linkGap)
          ? linkGap!.sentence
          : out.sentence;
    return {
      outcome: meteringHole ? 'failed' : out.outcome,
      error: meteringHole ? holeSentence : out.status === 'ran' ? undefined : out.sentence,
      // AND ON THE DAYS IT WORKED. The sentence is this seam's entire
      // owner-facing product — the three buckets and the day's spend, read
      // off the database — and returning it only as an `error` meant it
      // reached persistence exclusively when the batch failed.
      //
      // ALL THREE HALVES, AND SEAM 2's WAS THE ONE ON THE FLOOR. The competitor
      // report is the same database read aloud — "not seen in the top N", the
      // withheld stale-Labs clause, the third bucket for keywords nobody
      // measured, and the `heldUntilWeekly` disclosure that exists so silence is
      // not read as "nobody is beating you" — and this function built its summary
      // from `out.sentence` and `scan.sentence` and never read it. Every honesty
      // property seam 2 builds was computed correctly and delivered to nobody:
      // `finishRun(..., {summary})` is the only owner-facing sink there is.
      //
      // THE ORDER IS THE CLIPPING ORDER. `finishRun` bounds the summary at
      // 4,000 characters and clips the TAIL — by whole clauses, never through
      // one, and it says how many it took — so the clause that states the day's
      // money goes before the competitor lines, which state none. A tenant
      // tracking twenty rivals loses a rival's line before it loses the sentence
      // naming what the day cost.
      //
      // IT IS LAST OF THE THINGS THAT SPEAK ABOUT MONEY, not last in the
      // paragraph, and those are two different senses of "last". What the
      // contract requires is that the figure be READ after all spending; where
      // the clause then sits is a question about what an owner should lose
      // first, and the answer to that has not changed.
      //
      // THE BACKLINK CLAUSE SITS LAST AND IS SILENT ON `not_due`. It carries no
      // money figure, so it is the cheapest thing in the paragraph to lose to
      // the clip; and a run that did not look has nothing to report, which is
      // the same rule the cadence enforces one level down.
      summary: [
        out.sentence,
        scan?.sentence,
        dayTotal,
        competitorPart,
        backlinks && backlinks.status !== 'not_due' ? backlinks.sentence : '',
        // CVL-264 — same position and the same rule as the backlink clause,
        // one place further down: it carries no money figure either, so it is
        // the next cheapest thing to lose to `finishRun`'s tail clip, and a run
        // that did not look has nothing to report.
        linkGap && linkGap.status !== 'not_due' ? linkGap.sentence : '',
      ]
        .filter((part): part is string => Boolean(part))
        .join(' '),
      // NOT a claim that the run was free: every cent was already metered onto
      // the run row incrementally by the batch and by the scan, and returning
      // it again here would count the day's spend twice.
      costUsd: 0,
    };
  };
}
