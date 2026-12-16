import {
  SEO_RANK_BATCH_RUN_TYPE,
  dailyOperatorSpend,
  limitStep,
  operatorCostCap,
  rankMarketsDueOn,
  type ClaimedRunInfo,
  type PgDriver,
  type RunnerResult,
} from '@convertlyft/db';
import {
  foldMarketRuns,
  marketsWithKeywords,
  primaryMarket,
  type MarketRun,
} from './rank-market-plan';
import { runRankBatch } from './dataforseo-rank-batch';
import { competitorReport, secondaryDueOn } from './dataforseo-competitors-report';
import { DEEP_RHYTHM, dailyKeywords, dailySentence, deepOnlyMarkets, deepPass, deepPassOn, weeklySentence } from '../../../packages/db/src/seo-rank-deep';
import { refreshCompetitorSuggestions } from './dataforseo-competitors-run';
import { refreshBacklinkProfile } from './dataforseo-backlinks-run';
import { refreshLinkGap } from './dataforseo-link-gap-run';
import { refreshAiVisibility } from './ai-visibility-run';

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
  /** The site's daily limit (operatorCostCap): the day is said as its rounded share. */
  capUsd: number;
  /**
   * True when a half knows the ledger is short: an unbilled recovery (a task
   * the vendor created and billed whose acknowledgement never reached us), or a
   * charge the attempt fence refused to record. Either way the figure is a
   * FLOOR, and "as the providers billed it" is then a label it has not earned.
   */
  floor: boolean;
}): string {
  if (!(input.dayCostUsd > 0)) return '';
  // CVL-446 #7 (owner decision 2026-10-22): the day is said ROUNDED, as a share of today's limit, never in dollars.
  const words = limitStep(input.dayCostUsd, input.capUsd).used_words;
  return input.floor ? `${words} (at least: some of today's charges were not confirmed.)` : words;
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
    // SEO wave 2, P3: only the markets DUE on this run's date (their schedule).
    const scheduled = marketsWithKeywords(await rankMarketsDueOn(db, run.workspace_id, run.run_date));
    // CVL-482 1.13 (owner Q16): a search missed by two deep checks running is checked every 4 weeks, not daily
    // (seo-rank-deep.ts dailyKeywords); a market whose every search waits for its 4-weekly day buys nothing today.
    const daily = new Map<(typeof scheduled)[number], string[]>();
    for (const m of scheduled) {
      daily.set(m, await dailyKeywords(db as never, { workspaceId: run.workspace_id, runDate: run.run_date, locationCode: m.locationCode, languageCode: m.languageCode, device: m.device, keywords: m.keywords }));
    }
    const due = scheduled.filter((m) => daily.get(m)!.length > 0);
    // S35: the markets whose top 10 is not checked today but that have 2-weekly deep checks falling today.
    const deepOnly = await deepOnlyMarkets(db as never, run.workspace_id, run.run_date, due);
    /** One deep-only market: its searches due today, read to position 100; nothing else is bought for it. */
    const deepOnlyRun = async (market: (typeof deepOnly)[number]): Promise<MarketRun | null> => {
      const ref = { locationCode: market.locationCode, languageCode: market.languageCode, device: market.device };
      try {
        const deep = await deepPass(db as never, run, market, { on: true, batch: (d, o) => runRankBatch(d as never, o as never), sleep });
        if (!deep) return null;
        const missed = deep.notSeen > 0 ? `, ${deep.notSeen} not in the top 100` : '';
        return { market: ref, status: deep.status as never, chargeRecorded: true, unbilledRecovered: 0,
          sentence: deep.status === 'ran'
            ? `${deep.keywords} ${deep.keywords === 1 ? 'search was' : 'searches were'} read to position 100 today: ${deep.ranked} found in positions 11–100${missed}. ${DEEP_RHYTHM}`
            : `The check past the top 10 stopped: ${deep.status}.` };
      } catch (error) {
        return { market: ref, status: 'failed', sentence: error instanceof Error ? error.message : String(error), chargeRecorded: true, unbilledRecovered: 0 };
      }
    };
    if (due.length === 0 && deepOnly.length > 0) {
      // S35: a day with only deep checks due. They run under the same gate and ceiling; nothing else buys.
      const runs: MarketRun[] = [];
      for (const m of deepOnly) { const r = await deepOnlyRun(m); if (r) runs.push(r); }
      if (runs.length === 0) return { outcome: 'skipped', error: 'no deep checks due' };
      const f = foldMarketRuns(runs);
      return { outcome: f.outcome, error: f.everyMarketRan ? undefined : f.sentence, summary: f.sentence };
    }
    if (due.length === 0 && scheduled.length > 0) return { outcome: 'skipped', error: 'every tracked search due today is checked every 4 weeks' }; // CVL-482 1.13
    if (due.length === 0) {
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
      // state: a workspace whose owner has not started tracking yet — or one
      // who has added a market and not yet chosen keywords for it. The runner
      // refuses loudly and spends nothing rather than inventing a keyword
      // list, which is the point.
      // 0402: nothing to check is not a failure (it filled the run alerts every Monday): the run ends
      // 'skipped', spends nothing, and the SEO room keeps its own "track searches" prompt.
      return { outcome: 'skipped', error: 'no tracked keywords' };
    }

    // ONE MARKET AT A TIME, IN ORDER, AND NEVER IN PARALLEL.
    //
    // The batch's own note has said for as long as it has existed that the
    // upgrade path for several markets is "a locale list on the options plus a
    // platform-wide concurrency lease, not a Promise.all in this function"
    // (dataforseo-rank-batch.ts). This is that list, and serial is the whole
    // reason it is safe: the vendor's binding limit is 20 `tasks_ready` CALLS
    // PER MINUTE ACCOUNT-WIDE, and a tenant firing three markets at once would
    // spend a staggered start slot's worth of headroom by itself.
    //
    // Serial is also what makes the MONEY correct. `runRankBatch` gates on
    // `dailyOperatorSpend` before it buys, so a later market sees an earlier
    // market's spend and the tenant's one daily ceiling bounds all of them
    // together. Run concurrently they would each gate against the same
    // pre-spend total and could cross the cap between them.
    //
    // A THROW IN ONE MARKET DOES NOT TAKE THE OTHERS DOWN. The batch already
    // returns its stops as outcomes rather than throwing, but an unexpected
    // [removed when published: a note that named a real site or a private business detail]
    // positions lost because the US half hit something nobody predicted. It is
    // caught, recorded as that market's own failure, and the loop continues.
    //
    // IT CANNOT DOUBLE-CHARGE. Every market has its own intent tags —
    // `rankIntentTag` hashes the locale tuple and the device along with the
    // keyword — so a market that already posted today resumes against its own
    // rows and buys nothing twice, and a re-run after a partial night re-enters
    // each market at its own never-repost fence.
    // The market the workspace-level halves ride, and the one the competitor
    // report is about. `primaryMarket` explains why there is only one of them
    // and why it is the same market every night.
    const lead = primaryMarket(due)!;
    /** The LEAD market's day count, for the competitor report below. Counting
     *  every market's keywords into it would tell an owner we looked for a
     *  rival on keywords we never bought a SERP for in that country. */
    let leadTotalKeywords = 0;
    const results: MarketRun[] = [];
    for (const market of due) {
      const ref = {
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        device: market.device,
      };
      try {
        const out = await runRankBatch(db, {
          workspaceId: run.workspace_id,
          runDate: run.run_date,
          runId: run.id,
          attempt: run.attempt,
          targetDomain: market.targetDomain,
          depth: market.depth,
          keywords: daily.get(market) ?? market.keywords,
          locationCode: market.locationCode,
          languageCode: market.languageCode,
          device: market.device,
          sleep,
        });
        if (market === lead) leadTotalKeywords = out.totalKeywords;
        results.push({
          market: ref,
          status: out.status,
          sentence: out.sentence,
          chargeRecorded: out.chargeRecorded,
          unbilledRecovered: out.unbilledRecovered,
        });
        // CVL-388 S1: on the weekly slot, the searches today's top-10 check did not find get one check to
        // depth 100 (seo-rank-deep.ts), under the same gate and ceiling. Only after a daily batch that ran,
        // and only with CVL_RANK_DEEP_PASS=1 (the rollback is turning it off).
        if (out.status === 'ran') {
          const deep = await deepPass(db as never, run, market, {
            on: deepPassOn(), // S35: each search on its own day of the 2-week cycle (deepPassKeywords)
            batch: (d, o) => runRankBatch(d as never, o as never),
            sleep,
          });
          // S1-2: the daily sentence said "we did not look further"; once the weekly check ran, say what it read.
          if (deep && deep.status === 'ran') results[results.length - 1]!.sentence = weeklySentence(out.sentence, deep);
          else if (!deep && deepPassOn()) results[results.length - 1]!.sentence = dailySentence(out.sentence);
          if (deep && deep.status !== 'ran') {
            results.push({ market: ref, status: deep.status as never, sentence: `The check past the top 10 stopped: ${deep.status}.`, chargeRecorded: true, unbilledRecovered: 0 });
          }
        }
      } catch (error) {
        results.push({
          market: ref,
          status: 'failed',
          sentence: error instanceof Error ? error.message : String(error),
          // Nothing is claimed about the ledger here. An unexpected throw is
          // not evidence that a charge went unrecorded, and asserting a hole
          // would put "we cannot account for the money" in front of an owner
          // on the strength of a stack trace.
          chargeRecorded: true,
          unbilledRecovered: 0,
        });
      }
    }
    // S35: the deep-only markets of the day, after the due ones (serial, under the same ceiling).
    for (const m of deepOnly) { const r = await deepOnlyRun(m); if (r) results.push(r); }
    const folded = foldMarketRuns(results);
    // EVERY market, not any market, and that is the money rule rather than a
    // preference. The three halves below BUY, and they buy on top of whatever
    // the batch has already spent under one daily ceiling. A market that hit
    // contract drift, a metering failure or the daily stop has already decided
    // we do not buy more today; spending because a DIFFERENT market happened to
    // finish would be this file overruling that decision one market over.
    const mayBuyMore = folded.everyMarketRan && secondaryDueOn(run.workspace_id, run.run_date);

    // SEAM 2's SUGGESTION REFRESH, AND THE WHOLE OF WHAT SCHEDULES IT.
    //
    // WEEKLY, ON THE BATCH'S OWN DAY, because the Labs database refreshes
    // weekly (LABS_STALE_AFTER_DAYS) and a daily lookup buys an identical
    // answer six days in seven. `secondaryDueOn` is the slot the weekly
    // competitor REPORT already runs on — one derivation, one day, the rank
    // batch's Monday for every site since 2026-10-06 — so the tenant's
    // suggestions are refreshed on the same day their weekly competitor line
    // is printed.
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
    // requests per minute ACCOUNT-WIDE. Every tenant now makes it on the same
    // Monday, after their own batch and one tenant at a time (`rank-cron` runs
    // them serially), and the call goes through `seo-client.mjs`'s throttle.
    // The upgrade path, if the platform ever runs enough tenants for that to
    // bite, is one shared pre-flight per tenant run handed to both callers —
    // not a second budget.
    //
    // AND FOR ONE MARKET ONLY. `seo_competitors` is keyed
    // `(workspace_id, domain)` and its Labs columns — avg position, ETV, the
    // Labs database's own date — carry no market at all, so a second scan in a
    // second country would overwrite the first country's figures with numbers
    // read somewhere else and raise nothing. Until that table carries a market,
    // the scan rides `primaryMarket`: the same market every night, named in
    // `rank-market-plan.ts` as a stated limit rather than a judgement about
    // which of the owner's markets matters most.
    const scan = mayBuyMore
      ? await refreshCompetitorSuggestions(db, {
          workspaceId: run.workspace_id,
          runDate: run.run_date,
          runId: run.id,
          attempt: run.attempt,
          targetDomain: lead.targetDomain,
          locationCode: lead.locationCode,
          languageCode: lead.languageCode,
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
    //
    // ONCE PER RUN, NOT ONCE PER MARKET. A backlink profile is a fact about a
    // DOMAIN and carries no locale at all — the vendor's index does not have a
    // United States copy of a site's inbound links — so running it per market
    // would buy the same answer twice and bill for both.
    const backlinks = mayBuyMore
      ? await refreshBacklinkProfile(db, {
          workspaceId: run.workspace_id,
          runDate: run.run_date,
          runId: run.id,
          attempt: run.attempt,
          targetDomain: lead.targetDomain,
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
    //
    // ONCE PER RUN for the same reason as the backlink pull above: the link gap
    // is read off the same locale-free backlinks index.
    //
    // ponytail: PAUSED BY DEFAULT, owner decision 2026-10-05 ("pause, then 1
    // test each after the fix"). The link gap asks its question backwards —
    // our domain sits in the target list and every row linking to us is
    // dropped — so it always comes back with 0 rows, and AI visibility has
    // been paid for 5 times and stored 0 answers, cause unknown. Neither is
    // bought here until `SEO_AUTO_LINK_GAP=on` / `SEO_AUTO_AI_VISIBILITY=on`
    // are set on the Railway `rank-cron` service, which happens once each fix
    // is proven. The owner's "Run now" buttons do not come through here and
    // are not paused.
    const linkGap = mayBuyMore && process.env.SEO_AUTO_LINK_GAP === 'on'
      ? await refreshLinkGap(db, {
          workspaceId: run.workspace_id,
          runDate: run.run_date,
          runId: run.id,
          attempt: run.attempt,
          targetDomain: lead.targetDomain,
        })
      : null;
    // S20 — THE FIFTH HALF: AI VISIBILITY, ON A MONTH OF ITS OWN.
    //
    // The ticket asked for four lanes and this was the one with no runner at
    // all: the pull existed only behind `refresh-ai-visibility`, an owner
    // press in the SEO service's own `.mjs` client. Making it monthly was not
    // a gate to add — it was a vendor call to carry across the seam S34 named,
    // which `lib/ai-visibility-run.ts` now holds.
    //
    // IT RIDES THIS SLOT for the same reason the backlink pull and the link
    // gap do: no new run type, no new cron entry, no second scheduler. The
    // weekly slot is how often we may look; `laneDue('ai_visibility', ...)`
    // inside the runner is how often there is anything new to see, and that
    // cadence is written down once in `LANE_CADENCE`.
    //
    // ONCE PER RUN, NOT PER MARKET. The panel is asked about a DOMAIN; asking
    // it once per country would buy the same answers again and bill for each.
    //
    // AFTER the other halves, never beside them: all of them spend under one
    // daily ceiling, and each meter reads the spend the one before it landed.
    //
    // ponytail: PAUSED BY DEFAULT with the link gap above, same owner decision
    // and same switch-on rule: `SEO_AUTO_AI_VISIBILITY=on` on the Railway
    // `rank-cron` service once the fix is proven.
    const aiVisibility = mayBuyMore && process.env.SEO_AUTO_AI_VISIBILITY === 'on'
      ? await refreshAiVisibility(db, {
          workspaceId: run.workspace_id,
          runDate: run.run_date,
          runId: run.id,
          attempt: run.attempt,
          targetDomain: lead.targetDomain,
        })
      : null;
    // A charge that reached no row is not a run that worked, whichever half of
    // it spent the money — the day's spend reads short and CVL-86's stop is
    // blind by that amount, which is the state seam 1 ends `failed` for.
    //
    // EVERY HALF, AND THE BATCH'S WAS THE ONE MISSING. This read the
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
    //
    // ACROSS EVERY MARKET, NOT JUST ONE. `foldMarketRuns` has already asked the
    // question of each market's batch — a charge that reached no row, or one
    // the vendor's reply put no readable figure on, in ANY market leaves the
    // day's ledger short by exactly that much.
    const meteringHole =
      folded.meteringHole ||
      halfFailedToMeter(scan) ||
      halfFailedToMeter(backlinks) ||
      halfFailedToMeter(linkGap) ||
      halfFailedToMeter(aiVisibility);
    // AFTER EVERY HALF, AND THAT IS THE WHOLE POINT OF THE EXTRA SELECT.
    // Each half's own read was correct when it was taken and stale by the time
    // it was delivered; this one cannot be, because nothing after it spends.
    const dayCostUsd = await dailyOperatorSpend(db, run.workspace_id, run.run_date);
    // CVL-446 #7: said as its rounded share of the site's limit, so the limit is read only when there is a day to say.
    const dayTotal = dayCostUsd > 0
      ? dayTotalSentence({ dayCostUsd, capUsd: (await operatorCostCap(db, run.workspace_id)).capUsd, floor: folded.floor || meteringHole })
      : '';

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
      depth: lead.depth,
      // ONE MARKET, NAMED. The report reads sightings off SERPs we bought, and
      // since 0114 those SERPs can come from several countries. Both live rows
      // run at depth 100, so depth alone stopped identifying one market the
      // moment a second could exist — `readCompetitorSightings` is scoped on
      // [removed when published: a note that named a real site or a private business detail]
      // come back as two positions for one keyword in one place.
      market: {
        locationCode: lead.locationCode,
        languageCode: lead.languageCode,
        device: lead.device,
      },
      totalKeywords: leadTotalKeywords,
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
          : // S20 — and the fifth half spends under the same ceiling, so it
            // can be the one that leaves the ledger short.
            halfFailedToMeter(aiVisibility)
            ? aiVisibility!.sentence
            : folded.holeSentence;
    return {
      outcome: meteringHole ? 'failed' : folded.outcome,
      error: meteringHole
        ? holeSentence
        : folded.everyMarketRan
          ? undefined
          : folded.sentence,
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
        folded.sentence,
        scan?.sentence,
        dayTotal,
        competitorPart,
        backlinks && backlinks.status !== 'not_due' ? backlinks.sentence : '',
        // CVL-264 — same position and the same rule as the backlink clause,
        // one place further down: it carries no money figure either, so it is
        // the next cheapest thing to lose to `finishRun`'s tail clip, and a run
        // that did not look has nothing to report.
        linkGap && linkGap.status !== 'not_due' ? linkGap.sentence : '',
        // S20 — the AI visibility clause, last and on the same rule as the two
        // above it: no money figure, so it is the cheapest thing to lose to
        // `finishRun`'s tail clip, and a month we did not ask has nothing to
        // report. Its `not_due` sentence says what we hold and when; that
        // belongs on the screen, next to the figures it describes, and not in
        // a weekly paragraph about what this run did.
        aiVisibility && aiVisibility.status !== 'not_due' ? aiVisibility.sentence : '',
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
