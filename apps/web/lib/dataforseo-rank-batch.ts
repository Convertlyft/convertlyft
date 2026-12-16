import {
  SEO_RANK_BATCH_RUN_TYPE,
  addRunCostWithinBudget,
  dailyOperatorSpend,
  markRankIntentPosted,
  markRankIntentsPosting,
  markRankIntentsRefused,
  openRankIntents,
  operatorCostCap,
  holdPlatformSpend,
  releasePlatformSpend,
  spendBlock,
  spendBlockReason,
  type PgDriver,
} from '@convertlyft/db';
import { recordVendorCall } from '../vendor-calls.mjs';
import {
  DataForSeoError,
  MAX_TASKS_PER_POST,
  chunkTasks,
  type DataForSeoResult,
} from './dataforseo-client';
import { dataForSeoAccount, serpTaskPostUsdPerPage } from './dataforseo-account';
import {
  checkSerpReprice,
  normaliseDepth,
  quoteSerpBatch,
  type SerpQuote,
} from './dataforseo-rank';
import {
  costDisagreement,
  echoMismatch,
  postChunk,
  postCreatedNothing,
  postFailureStatus,
  reclaimByTag,
  recordRefusedTasks,
} from './dataforseo-rank-tasks';
import { settleAndReport, type RankBatchOutcome } from './dataforseo-rank-report';
import {
  meteringStopSentence,
  preflightRankBatch,
  stopSentence,
  type RankBatchStatus,
} from './dataforseo-rank-preflight';

export type { RankBatchOutcome } from './dataforseo-rank-report';

/**
 * CVL-96 S8b — the daily rank batch runner.
 *
 * IT SPENDS THROUGH CVL-86, NOT BESIDE IT. This ticket names CVL-86 (budget
 * stop, scheduler) as its dependency, so the batch is an operator run: it is
 * claimed like every other run, its ceiling is the tenant's own
 * `operator_daily_cost_cap_usd`, and every cent is metered through
 * `addRunCostWithinBudget`, which lands the delta on `operator_runs.cost_usd`
 * and judges the day in the same call. A tenant already at its ceiling is
 * therefore refused before the first POST, and a tenant that crosses it
 * mid-batch stops mid-batch. Nothing here owns a cap, a ledger or a spend
 * query of its own; a second one of any of those would have produced two
 * ceilings and no bound.
 *
 * The shape follows the operator manual's ceiling procedure
 * (`.claude/skills/cvl-conversion-operator/reference/dataforseo.md` §3) rather than
 * the happy path:
 *
 *   intent rows → free pre-flight → repricing ladder → recover by tag
 *   → ceiling check → chunked task_post → poll tasks_ready → task_get
 *
 * Six rules decide whether the output is honest:
 *
 * 1. NOTHING IS SPENT BEFORE THE GATE, and the gate reads the same ceiling
 *    the meter enforces.
 * 2. THE LEDGER IS THE ENVELOPE, AND IT IS WRITTEN FIRST — manual §3.4's own
 *    order: `ledger += envelope.cost`, THEN assert it equals Σ `tasks[].cost`,
 *    THEN abort on breach. Asserting first keeps a chunk the vendor already
 *    charged for off CVL-86's ledger, which is the very failure this seam
 *    exists to close and so may not be the shape of its own guard.
 * 3. UNMEASURED IS NOT UNRANKED. Every stop marks the day's keywords MISSING
 *    in the database, and the report is tallied from that database rather
 *    than from what this function happens to remember.
 * 4. A RE-RUN MUST NOT DOUBLE-CHARGE, AND THE ROW SAYS SO BEFORE THE POST
 *    LEAVES. There is no server-side idempotency key, so an ambiguous POST
 *    is never retried. Recovery by tag from the free `tasks_ready` list is
 *    how those keywords are eventually measured, but it cannot be what makes
 *    the rule safe: that list holds only COMPLETED tasks, so throughout the
 *    queue's own turnaround it is empty and recovers nothing. The safety is
 *    the stamp — `post_attempted_at`, written before the request goes out —
 *    and a stamped row with no id is never bought again, at any cost to
 *    today's coverage. Recovery is also an admission: the charge it recovers
 *    was never metered, so the day's figure becomes a floor and the sentence
 *    stops calling it a bill.
 *
 *    THE STAMP COMES OFF FOR ONE ANSWER ONLY — the vendor stating it created
 *    nothing AND CHARGED NOTHING, IN FIELDS WE READ. That is an envelope-level
 *    refusal whose own `cost` is zero and whose `tasks` array is empty, and it
 *    is ALSO a per-task refusal inside an otherwise-OK envelope (manual §1's
 *    "#1 trap") whose own `cost` field is zero. The cost is not a formality: a
 *    refusal billed at a non-zero price passes §3.4's assertion perfectly,
 *    because its charge sits inside the sum that assertion compares, so
 *    nothing else in the reply distinguishes it from a free one. And it is not
 *    a definition either — the manual's code table classifies codes, it does
 *    not price them, so "a refusal envelope is free" was our assumption until
 *    the transport started carrying the envelope's two numbers to the caller.
 *
 * 5. A PAID TASK ID OUTLIVES THE RUN THAT BOUGHT IT. `task_get` by stored id
 *    is free for 30 days; a run's own poll budget is 90 minutes. Everything
 *    still queued at that cutoff is marked `missing` — honest — and then
 *    collected by a LATER RUN through `carriedOverRankIntents`, because this
 *    run's own outcome (`published`) is terminal and nothing re-claims it.
 *
 *    A TASK ACKNOWLEDGED `40601`/`40602` IS ALREADY ONE OF THOSE IDS. The
 *    vendor created it and put it straight in the queue, so it is paid for;
 *    only `20100` used to reach a row, and a queued task's id was written
 *    nowhere at all.
 *
 * 6. NO FIGURE IN THE OWNER'S SENTENCE IS THIS FUNCTION'S MEMORY. The refusal
 *    count and the unbilled-recovery count used to be local `let`s, so the
 *    second attempt of a day reported neither and described those rows with
 *    the generic "we could not measure today" — a fact we had held, written a
 *    sentence about, and dropped. Both are row state now
 *    (`refused_status_code`, and a task id with `market_verified = false`),
 *    and the report reads them like everything else it says.
 */

export interface RankBatchOptions {
  workspaceId: string;
  /** The TENANT's calendar day (see operator-runs.runDateFor). */
  runDate: string;
  /** The CVL-86 run this batch is an attempt of. Spend meters onto it. */
  runId: string;
  attempt: number;
  targetDomain: string;
  depth: number;
  keywords: readonly string[];
  locationCode: number;
  languageCode: string;
  device: string;
  /** Test/override hook; production resolves the workspace column. */
  capUsd?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * ponytail: one locale tuple per tenant, and the tenant's own POSTs run one
 * after another. The vendor multiplies price by keywords × locations ×
 * languages × devices, and its binding limit is 30 CONCURRENT requests —
 * spending that budget inside a single tenant is what would make the
 * staggered cron (packages/db seo-rank.rankBatchWindow) pointless. Serial
 * chunks cannot breach it. The upgrade path, when a tenant needs several
 * markets, is a locale list on the options plus a platform-wide concurrency
 * lease, not a Promise.all in this function.
 */
/**
 * CVL-712: the batch holds its quote against the platform day from its gate (step 5) until it ends, whichever way it
 * ends: the hold is taken inside, let go here.
 */
export async function runRankBatch(
  db: PgDriver,
  opts: RankBatchOptions,
): Promise<RankBatchOutcome> {
  const held: { hold?: string } = {};
  try {
    return await runHeldRankBatch(db, opts, held);
  } finally {
    await releasePlatformSpend(db, held.hold);
  }
}

async function runHeldRankBatch(
  db: PgDriver,
  opts: RankBatchOptions,
  held: { hold?: string },
): Promise<RankBatchOutcome> {
  const sleep = opts.sleep ?? defaultSleep;
  const depth = normaliseDepth(opts.depth);
  const emptyQuote = quoteSerpBatch({ keywords: 0, depth, runsPerMonth: 1 });
  let costUsd = 0;
  /** False only when the free pre-flight could not reach the vendor at all.
   *  Collection is free, so it runs on every other path; against a vendor we
   *  have just failed to reach it is 200 `task_get`s through three retries
   *  each, all failing for the reason the pre-flight already named. */
  let preflightReachedVendor = true;
  /**
   * FALSE ONCE ANY METER THIS BATCH MADE WAS REFUSED BY THE ATTEMPT FENCE.
   * The money left the account and `operator_runs.cost_usd` does not hold it,
   * so the day's figure is a FLOOR and must not wear the provider's
   * authority. It rides out on the outcome because only the runner — which
   * reads the day after every half has spent — can apply that label.
   */
  let chargeRecorded = true;

  /** Every exit runs through the report, which reads the DATABASE rather
   *  than what this function happens to remember — the refusal count and the
   *  unbilled-recovery count included, which is why neither travels here.
   *  `reason` is tail-free: what the day actually holds is the report's
   *  sentence to compose, because only it has read the rows. */
  const finish = (
    status: RankBatchStatus,
    reason: string,
    quote: SerpQuote = emptyQuote,
  ): Promise<RankBatchOutcome> =>
    settleAndReport(
      db,
      opts,
      depth,
      { status, reason, quote, costUsd, chargeRecorded, preflightReachedVendor },
      sleep,
    );

  // 1. Intent rows BEFORE anything else (manual §4) — they cost nothing, and
  //    they are what makes a resumed run free instead of double-charged AND
  //    what lets any failure below be recorded as MISSING rather than as a
  //    day that quietly has no keywords in it.
  const rows = await openRankIntents(db, {
    workspaceId: opts.workspaceId,
    runDate: opts.runDate,
    depth,
    locationCode: opts.locationCode,
    languageCode: opts.languageCode,
    device: opts.device,
    targetDomain: opts.targetDomain,
    keywords: opts.keywords,
  });

  // 2. The free pre-flight: balance and the vendor's own live price map.
  let account;
  try {
    account = await dataForSeoAccount();
  } catch {
    preflightReachedVendor = false;
    return finish(
      'failed',
      stopSentence(
        'failed',
        "We could not check the search-data account before spending, so we did not run today's " +
          'position check.',
      ),
    );
  }

  // 3. The repricing ladder. Beyond tolerance we stop rather than quietly
  //    spend more of the owner's money than the quote said.
  const livePerPage = serpTaskPostUsdPerPage(account.price);
  const reprice = checkSerpReprice(livePerPage);
  if (reprice.action === 'page_contract_drift') {
    return finish('contract_drift', stopSentence('contract_drift'));
  }
  if (reprice.action === 'halt_tenant') {
    return finish('halted_tenant', stopSentence('halted_tenant', reprice.reason));
  }

  // 4. Manual §4.4: before buying anything, try to recover ids for rows a
  //    previous attempt may have posted without recording. The ready-list is
  //    free and echoes our own tag, which is exactly why the tag is a hash of
  //    the inputs rather than a UUID.
  //    THE COUNT IS EVIDENCE. A row it recovers had no task id here and one
  //    at the vendor, so that task was created and BILLED with no envelope
  //    ever read and nothing metered. Discarding the count is what let a
  //    resumed run print "$0.00 ... as the providers billed it" on a day the
  //    provider did bill; it travels to the sentence instead.
  //    THE COUNT IS NOT KEPT HERE. A recovered row is one holding a task id
  //    with no acknowledgement behind it, which is exactly `market_verified =
  //    false`, so the report counts it off the database like every other
  //    figure — and the SECOND attempt of such a day can then still say the
  //    day's spend is a floor, which a counter reset per invocation could not.
  await reclaimByTag(db, opts.workspaceId, rows, sleep);
  // WHAT THE VENDOR DEMONSTRABLY NEVER TOOK — and no id alone does not say
  // that. A row whose POST left and whose reply was lost also has no id, and
  // the ready-list cannot tell us anything about it until the task finishes,
  // so `reclaimByTag` above returned nothing for it. Buying it again is the
  // one mistake with no undo, so the stamp is part of the test: never posted
  // AND never attempted. A stamped row waits instead, and the report says it
  // waited.
  const toPost = rows.filter((row) => row.taskId === null && !row.postAttempted);

  // 5. The quote covers only what we are actually about to buy: a resumed
  //    run reposts nothing and therefore predicts nothing.
  const quote = quoteSerpBatch({
    keywords: toPost.length,
    depth,
    runsPerMonth: 1,
    usdPerPage: livePerPage,
  });
  const cap =
    opts.capUsd !== undefined
      ? { capUsd: opts.capUsd, isPlatformDefault: false }
      : await operatorCostCap(db, opts.workspaceId);
  const verdict = preflightRankBatch({
    predictedUsd: quote.usdPerRun,
    capUsd: cap.capUsd,
    capIsPlatformDefault: cap.isPlatformDefault,
    daySpendUsd: await dailyOperatorSpend(db, opts.workspaceId, opts.runDate),
    balanceUsd: account.balanceUsd,
  });
  if (verdict.action === 'abort') return finish('halted_budget', verdict.sentence, quote);
  // 0265: THE ACCOUNT'S CREDITS AND THE PLATFORM CEILING, ASKED HERE TOO.
  // rank-cron asks before it schedules, but a run the worker claimed (a new
  // site's first batch) reached this function without passing that check and
  // bought before any gate saw it. CVL-712 (0539): the quote is HELD against
  // the platform day, not only checked, so concurrent buyers cannot each pass.
  // A resumed batch with nothing left to post has nothing to hold (0539 refuses 0): the check alone, as before.
  if (quote.usdPerRun > 0) {
    const platform = await holdPlatformSpend(db, opts.workspaceId, quote.usdPerRun);
    // Closed on anything that is not a hold (review of the stack, finding 4), not only on a block we know.
    if (!platform.hold) return finish('halted_budget', spendBlockReason(platform.block ?? 'platform'), quote);
    held.hold = platform.hold;
  } else {
    const block = await spendBlock(db, opts.workspaceId);
    if (block) return finish('halted_budget', spendBlockReason(block), quote);
  }

  // 6. Chunked POSTs, metered onto the run as each envelope lands.
  const byTag = new Map(rows.map((row) => [row.tag, row]));
  for (const planned of chunkTasks(toPost, MAX_TASKS_PER_POST)) {
    // BEFORE THE REQUEST LEAVES, not after it returns. Everything after this
    // line can be lost — the reply, the process, the machine — and the one
    // fact that must survive is that these keywords may now be bought.
    // CVL-1039: and only the keywords the stamp CLAIMED are posted. A tag
    // another live process stamped since this batch read the day is theirs.
    const claimed = new Set(await markRankIntentsPosting(db, opts.workspaceId, planned.map((row) => row.tag)));
    const chunk = planned.filter((row) => claimed.has(row.tag));
    if (chunk.length === 0) continue;
    const tags = chunk.map((row) => row.tag);
    let posted: DataForSeoResult<unknown>;
    try {
      posted = await postChunk(chunk, depth, opts, sleep);
    } catch (error) {
      // The vendor refusing the envelope AT ITS OWN STATED COST OF ZERO, with
      // no tasks in it, is the one answer that proves it created nothing and
      // charged nothing — so the stamp comes back off and these keywords stay
      // buyable. Those two numbers are read off the refusal now rather than
      // assumed from its code (`postCreatedNothing`). A 502, a timeout, an
      // unreadable cost, or a refusal that priced itself proves nothing of the
      // kind, and the stamp stays on.
      const chargedForRefusing =
        error instanceof DataForSeoError ? (error.envelope?.costUsd ?? 0) : 0;
      // AND IT IS WRITTEN DOWN, not merely acted on. Both numbers above were
      // READ off this envelope; recording neither left the row identical to a
      // POST the provider never answered — `post_attempted_at` set, no task id,
      // no refusal code — which is byte-for-byte `tallyRankRows`' unknownPosts
      // test. The next attempt of the same day then told the owner "an earlier
      // check was sent and no answer we could match to them came back" and
      // promised to "collect them for free if the provider can still tell us".
      // An answer came back; we parsed it, priced it and metered it. No task
      // was ever created, so the promise could never come due. That is the same
      // pair of false claims the per-task path records refusals to prevent,
      // one level up — the envelope's.
      //
      // The price decides the stamp, per `markRankIntentsRefused`: zero lifts
      // it, a charge keeps it. NULL is for the third case — an envelope that
      // priced itself at zero while reporting tasks. Those tasks may exist and
      // may bill later, so "free" is not a thing we can show, and the row keeps
      // its stamp and reads as unpriced rather than as free.
      if (error instanceof DataForSeoError && error.envelope !== null) {
        const provable = postCreatedNothing(error)
          ? 0
          : chargedForRefusing > 0
            ? chargedForRefusing
            : null;
        await markRankIntentsRefused(
          db,
          opts.workspaceId,
          tags.map((tag) => ({ tag, statusCode: error.statusCode, costUsd: provable })),
        );
      }
      if (chargedForRefusing > 0) {
        // AND A REFUSAL THAT BILLED US IS STILL A BILL. Rule 2 is the
        // envelope's, whatever the envelope answered: reading the charge and
        // then dropping it because the request failed leaves money off the
        // column CVL-86's daily stop sums, which is the same hole the §3.4
        // ordering above exists to close. Nothing is said about it — the stop
        // sentence names the refusal — but the day's figure counts it.
        costUsd += chargedForRefusing;
        // 0265: a refusal that billed us is one vendor_calls row (the credit charge).
        await recordVendorCall(db, {
          workspaceId: opts.workspaceId, vendor: 'dataforseo', endpoint: '/v3/serp/google/organic/task_post',
          feature: `run:${SEO_RANK_BATCH_RUN_TYPE}`, status: 'refused', costUsd: chargedForRefusing, costSource: 'vendor', actionKind: 'rank-check',
          meta: { runId: opts.runId, attempt: opts.attempt, statusCode: error instanceof DataForSeoError ? error.statusCode : null, tasks: tags.length, depth },
        });
        // AND THE METER'S ANSWER IS READ HERE TOO. This call's return value
        // used to be discarded, so a refusal charge fenced off the ledger
        // vanished with nothing said — the same shape as the fence below, on
        // the path that runs when the POST itself failed. Named by the same
        // critic as F1's second instance.
        const refusalMeter = await addRunCostWithinBudget(db, {
          runId: opts.runId,
          attempt: opts.attempt,
          workspaceId: opts.workspaceId,
          runDate: opts.runDate,
          deltaUsd: chargedForRefusing,
          capUsd: opts.capUsd,
        });
        if (!refusalMeter.landed) chargeRecorded = false;
      }
      const status = postFailureStatus(error);
      return finish(status, stopSentence(status), quote);
    }

    // MANUAL §3.4 IN ITS OWN ORDER: ledger first, assertion second, abort
    // third. The reverse returns on a reply whose envelope cost is perfectly
    // readable and never meters it, leaving a chunk the vendor already charged
    // for off the column CVL-86's stop sums. The batch still stops; what it no
    // longer does is stop by hiding the charge.
    costUsd += posted.costUsd;
    // 0265: the envelope is one vendor_calls row (the credit charge), before
    // the legacy figure lands on the run.
    await recordVendorCall(db, {
      workspaceId: opts.workspaceId, vendor: 'dataforseo', endpoint: '/v3/serp/google/organic/task_post',
      feature: `run:${SEO_RANK_BATCH_RUN_TYPE}`, status: 'ok', costUsd: posted.costUsd, costSource: 'vendor', actionKind: 'rank-check',
      // S35: the depth, so Admin can say what the 2-weekly checks past the top 10 cost a month (depth 100).
      meta: { runId: opts.runId, attempt: opts.attempt, tasks: tags.length, depth },
    });
    const meter = await addRunCostWithinBudget(db, {
      runId: opts.runId,
      attempt: opts.attempt,
      workspaceId: opts.workspaceId,
      runDate: opts.runDate,
      deltaUsd: posted.costUsd,
      capUsd: opts.capUsd,
    });
    // MANUAL §5(b), AND BEFORE A SINGLE TASK ID IS WRITTEN DOWN. The POST echo
    // is the only place `device` and the acknowledged KEYWORD appear at all —
    // `task_get` returns no device, and on the vendor's `empty` state it
    // returns no keyword either, which is the one state that still produces an
    // affirmative "not seen in the top 20". So a mobile SERP bought against a
    // desktop tuple, and an acknowledgement labelled with the wrong query, are
    // both caught here or never. Attaching
    // the ids first and returning afterwards made the discard ADVISORY:
    // `finish()` collects every outstanding id on its way out. Leaving them
    // unwritten is the discard the manual asks for; `contract_drift` is what
    // makes it durable, because the vendor answered a request we did not send
    // (§6's page) and terminal means the same ids are not reclaimed by tag
    // tomorrow and settled as this tenant's positions.
    const echo = echoMismatch(posted, opts, depth, byTag);
    if (echo) {
      return finish(
        'contract_drift',
        stopSentence(
          'contract_drift',
          // The tail has to fit all five fields the echo may disagree on. It
          // used to say "in the market this site is tracked in", which is
          // true of a location, a language or a device and false of a
          // keyword: a reply about the wrong QUERY is not a market problem.
          `${echo}, so we could not use what it sent back for these keywords`,
        ),
        quote,
      );
    }

    // EVERY TASK THE VENDOR CREATED, WHICHEVER OF THE TWO WAYS IT SAID SO.
    // `20100 Task Created.` is the ordinary acknowledgement; `40601`/`40602`
    // mean the same task exists and went straight into the queue (manual §1 —
    // "null because it isn't finished, not because it's empty"). Both are paid
    // ids. Only the first used to reach a row, so a queued task's id was
    // written nowhere: the row kept its stamp, was correctly never bought
    // again, and the result we had paid for was fetched by nothing, ever.
    const acknowledged = [...posted.createdTasks, ...posted.pendingTasks];
    let attached = 0;
    for (const created of acknowledged) {
      // Matched by the tag the vendor echoed, not by response order. The id
      // is written market-VERIFIED: `echoMismatch` has just held this reply
      // against the tenant's whole tuple — keyword, locale, device and depth —
      // which is the only place any of them can be checked.
      const row = created.tag ? byTag.get(created.tag) : undefined;
      if (!row) continue;
      attached += 1;
      if (await markRankIntentPosted(db, opts.workspaceId, row.tag, created.id, true)) {
        row.status = 'posted';
        row.taskId = created.id;
      }
    }
    if (attached < acknowledged.length) {
      // WE PAID FOR TASKS THAT BELONG TO NO KEYWORD. The `tag` echo is the
      // single affordance the never-repost rule rests on (manual §4): without
      // it a task id cannot be attached to the row that bought it, cannot be
      // recovered from `tasks_ready` either, and the day ends with a tidy "we
      // could not measure these" over a full charge. So it PAGES (manual §6 —
      // a schema key we depend on going missing) and stops rather than buying
      // the next chunk against the same broken echo.
      //
      // MEASURED 2026-08-16 (free sandbox task_post): the acknowledgement's
      // `data` echo carries {api, function, se, se_type, keyword, depth,
      // device, language_code, location_code, tag} and returns `tag`
      // byte-for-byte. This guard is what says so the day it stops.
      //
      // `aborted_script` is terminal, so tasks an EARLIER chunk of this run
      // already attached are not collected today. Their ids stay on the
      // intent rows and the vendor holds results for 30 days, so the next
      // run this tenant has picks them up for free through
      // `carriedOverRankIntents` — which is why a contract we cannot read may
      // stop the endpoint without also throwing that money away.
      return finish(
        'contract_drift',
        stopSentence(
          'contract_drift',
          'the provider stopped labelling which keyword each result belongs to, so we could ' +
            'not match what we bought back to your keywords',
        ),
        quote,
      );
    }

    // MANUAL §1's "#1 TRAP": envelope `20000` with per-task refusals inside
    // it. A 100-task POST that came back with 12 tasks at 40501 — an
    // unsupported locale pair, an over-long keyword; owner-supplied lists
    // produce these — looks identical to a clean 88 unless someone reads
    // `tasks[i].status_code`.
    //
    // WHAT IS RECORDED IS THE VENDOR'S OWN TWO FIELDS: the code it refused
    // with, which decides whether the owner is told about weather or about
    // their own configuration, and the cost, which decides whether the
    // pre-POST stamp may come off at all. The guard this replaces was written
    // as `if (!isCompleteBatch(posted))` around a call that already answers 0
    // on an empty refusal list — deleting the guard changed nothing, which is
    // what made it decoration. The work is unconditional now, and the two
    // fields it reads are the point.
    await recordRefusedTasks(db, opts.workspaceId, chunk, posted);

    // MANUAL §3.4's ASSERTION, AND IT ABORTS AFTER THE IDS ARE DOWN. The
    // order that matters is the ledger's: the charge was metered the moment
    // the envelope landed, several lines above, and nothing since has spent
    // anything. Returning before writing the ids, though, orphaned a chunk we
    // had already paid for AND already recorded — no row could collect it
    // free later, and a following attempt would reclaim those same tasks by
    // tag and report their charge as one the provider never told us about,
    // while it sat on the ledger being quoted in the same sentence.
    //
    // THE FENCE IS THE SAME SHAPE and was missed the first time round. It
    // returned before the attach loop, and `metering_failure` lands `failed`,
    // which IS claimable — so the next attempt reclaimed those very tasks by
    // tag and told the owner "the provider charged for them and never told us
    // how much". The provider had said exactly how much; our own fence
    // refused to record it. It stops here, after the ids.
    if (!meter.landed) {
      // Another attempt of this run superseded ours while we were spending.
      // The money left the account and no row holds it — a metering hole, and
      // the sentence says which way it leans. AND SO DOES THE DAY'S LABEL:
      // this clause and the day total sat in one paragraph, the first saying
      // the ledger is short and the second closing "as the providers billed
      // it", because the flag stopped here instead of travelling.
      chargeRecorded = false;
      return finish(
        'metering_failure',
        meteringStopSentence({
          reason: 'the run was superseded while the check was in progress',
          chargedUsd: posted.costUsd,
          recorded: false,
        }),
        quote,
      );
    }

    const disagreement = costDisagreement(posted);
    if (disagreement) {
      return finish(
        'metering_failure',
        meteringStopSentence({ reason: disagreement, chargedUsd: posted.costUsd, recorded: true }),
        quote,
      );
    }
    if (meter.halted) {
      // CVL-86's stop, mid-batch and honoured mid-batch (manual §3.4).
      return finish(
        'halted_budget',
        stopSentence(
          'halted_budget',
          "We stopped part-way through today's position check: this site's daily spend limit " +
            'was reached.',
        ),
        quote,
      );
    }
  }

  // 7. Collection (inside finish): poll the free ready-list, then fall back
  //    to task_get by stored id for anything it never listed.
  return finish('ran', '', quote);
}
