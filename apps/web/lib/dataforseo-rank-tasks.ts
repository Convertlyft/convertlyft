import {
  clearRankIntentsPosting,
  markRankIntentPosted,
  markRankIntentsRefused,
  trackedCompetitorDomains,
  type PgDriver,
  type RankIntentRow,
} from '@convertlyft/db';
import {
  DataForSeoError,
  DataForSeoMeteringError,
  dataForSeoGet,
  dataForSeoPost,
  type DataForSeoResult,
} from './dataforseo-client';
import { SERP_SE_DOMAIN } from './dataforseo-rank';
import { collectTask, failureCode, withRetry, type CollectContext } from './dataforseo-rank-collect';
import type { RankBatchStatus } from './dataforseo-rank-preflight';

/**
 * CVL-96 S8b — the rank batch's traffic with the vendor: buying tasks,
 * recovering the ones whose acknowledgement was lost, and collecting them.
 *
 * Split from `dataforseo-rank-batch.ts` so the runner reads as the sequence
 * of decisions it is (gate → buy → meter → report) with the transport
 * mechanics one level down.
 */

const TASK_POST_PATH = '/serp/google/organic/task_post';
const TASKS_READY_PATH = '/serp/google/organic/tasks_ready';

/** An envelope-level refusal charged nothing, so retrying it is free. 40209
 *  IS the 30-concurrent cap this module's own batching predicts hitting, so
 *  a hot loop against it would be self-inflicted. */
const POST_RETRY_ATTEMPTS = 3;
const POST_RETRY_BASE_MS = 1_000;

/**
 * The manual's collection loop: `tasks_ready` on a 60-second cadence with a
 * 90-minute hard cutoff — twice the standard queue's 45-minute target — then
 * `task_get` by stored id, which is free and works for 30 days whether or
 * not the task ever appeared in the ready list. That asymmetry (3-day ready
 * list, 30-day id) is the entire crash-recovery story, and MEASURED
 * 2026-08-15 it is not theoretical: the sandbox never listed the tasks we
 * had just posted, and every one of them was still collected by stored id.
 */
export const POLL_EVERY_MS = 60_000;
export const POLL_MAX_ATTEMPTS = 90;

/**
 * How far the envelope's own `cost` may sit from Σ `tasks[].cost` before we
 * stop trusting either. Both come from the same reply in the same units; the
 * only slack needed is IEEE-754 addition over at most 100 terms of ~$0.0006.
 */
const COST_AGREEMENT_EPSILON_USD = 1e-6;

/** The tenant and the one market it is tracked in. */
export interface RankBatchTarget {
  workspaceId: string;
  targetDomain: string;
  locationCode: number;
  languageCode: string;
  device: string;
}

/**
 * One chunk, posted ONCE unless the vendor itself refused the whole request.
 *
 * The difference is the whole double-charge story. An envelope refusal
 * (40209 concurrency, 40202 rate, 500xx) means nothing was created and the
 * envelope's cost is 0 — free to retry. A transport failure means the reply
 * never arrived: a gateway 502 or a 120-second timeout can land after the
 * vendor accepted and began billing 100 tasks, and reposting it charges the
 * owner twice because there is no idempotency key (manual §4). Those are
 * recovered by tag on the next attempt instead.
 */
export async function postChunk(
  chunk: readonly RankIntentRow[],
  depth: number,
  target: RankBatchTarget,
  sleep: (ms: number) => Promise<void>,
): Promise<DataForSeoResult<unknown>> {
  const payload = chunk.map((row) => ({
    keyword: row.keyword,
    location_code: target.locationCode,
    language_code: target.languageCode,
    device: target.device,
    se_domain: SERP_SE_DOMAIN,
    depth,
    tag: row.tag,
  }));
  for (let attempt = 0; ; attempt++) {
    try {
      return await dataForSeoPost(TASK_POST_PATH, payload);
    } catch (error) {
      const free = error instanceof DataForSeoError && error.retryable && error.fromEnvelope;
      if (!free || attempt >= POST_RETRY_ATTEMPTS - 1) throw error;
      await sleep(POST_RETRY_BASE_MS * 2 ** attempt);
    }
  }
}

/**
 * Did this failure prove the vendor created nothing AND charged nothing?
 * That is what lets the pre-POST stamp come off and the keywords be bought
 * later today — the single guard the whole never-repost rule stands on.
 *
 * IT IS READ, NOT INFERRED, and it used to be inferred. This said "an
 * envelope carrying a refusal `status_code`, which BY DEFINITION reports
 * `cost: 0` and no tasks" — and nothing read either field: `readEnvelope`
 * throws at the status check strictly before it touches `envelope.cost`, so
 * both were parsed into an object and dropped. The manual's §1 code table
 * classifies codes for retry/halt/page and nowhere prices them, so "by
 * definition" was this file's assumption standing in for the authority's. An
 * envelope answering a refusal code while carrying a non-zero `cost` (or a
 * non-empty `tasks` array) would have unstamped the whole chunk, and the next
 * attempt would re-POST keywords the vendor was already billing for — the
 * same double charge the per-task refusal is already gated against, one level
 * up. So the envelope's own two numbers travel on the error and are read here.
 *
 * `DataForSeoMeteringError` is deliberately excluded even though it IS a
 * `DataForSeoError` with `fromEnvelope: true` — the envelope did not refuse
 * anything there. It answered 20000, created the tasks and simply failed to
 * say what it charged. Reading it as a refusal would repost a paid batch,
 * which is the exact failure the stamp exists to prevent.
 */
export function postCreatedNothing(error: unknown): boolean {
  return (
    error instanceof DataForSeoError &&
    !(error instanceof DataForSeoMeteringError) &&
    error.envelope !== null &&
    error.envelope.costUsd === 0 &&
    error.envelope.taskCount === 0
  );
}

/**
 * The other half of manual §5(b): the request echo.
 *
 * The collection check reads the RESULT's locale, but the result carries no
 * `device` — MEASURED 2026-08-15, `task_get`'s own `tasks[].data` echo is only
 * {api, function, se, se_type}. `task_post`'s echo, by contrast, repeats the
 * whole request: keyword, location_code, language_code, device, depth, tag. So
 * the tuple we asked for is verified HERE, at the acknowledgement, which is
 * also the earliest moment a wrong market can be caught — before we spend the
 * rest of the batch on it.
 *
 * WHICH FIELDS MAY BE ABSENT IS NOT A UNIFORM RULE, because they do not have
 * uniform coverage. `location_code` and `language_code` are re-checked on
 * every collected result (`localeMatches`), so an echo that stops carrying
 * them costs nothing here. `device` and `depth` HAVE NO OTHER CHECKPOINT
 * ANYWHERE — `task_get` returns neither — so "compare it if it is there"
 * disarms the only guard they have on precisely the day the schema drifts,
 * and a mobile SERP is then stored as the tenant's desktop rank. Manual §6
 * classes a schema key we depend on going missing as a PAGE, which is what
 * `contract_drift` is; this says so instead of falling quiet.
 *
 * The fourth field of §5(b)'s tuple, `se_domain`, is NOT checked here — it is
 * checked on the result, where the vendor is measured to return it
 * (`dataforseo-rank-collect.localeMatches`). Duplicating it against an echo we
 * have not measured would add a branch nothing can exercise.
 *
 * THE ECHOED `keyword` IS CHECKED HERE TOO, and it is the field that makes
 * this function's verdict worth storing as `market_verified`. The row→task
 * binding rests entirely on the vendor echoing our `tag`; nothing else asserts
 * that echo is RIGHT rather than merely present. `collectTask` can cross-check
 * it against the result's own `keyword` — except on the vendor's `empty`
 * state, where there IS no result, and where the seam nonetheless makes the
 * affirmative claim "not seen in the top 20". That claim's whole evidence is
 * this acknowledgement, so this is where the query has to be verified: a
 * mislabelled ack inside a 100-task batch otherwise files one keyword's empty
 * SERP as another keyword's absence, in the tenant's own history, with nothing
 * erroring.
 */
export function echoMismatch(
  posted: DataForSeoResult<unknown>,
  target: RankBatchTarget,
  depth: number,
  /** The rows this chunk was posted for, by the tag the vendor echoes. */
  byTag: ReadonlyMap<string, RankIntentRow>,
): string | null {
  const wrong = (field: string, got: unknown, want: unknown): string =>
    `the provider acknowledged a different ${field} (${String(got)}) than we asked for ` +
    `(${String(want)})`;
  const silent = (field: string): string =>
    `the provider stopped saying which ${field} it checked`;
  for (const echo of posted.taskData) {
    // Which keyword this acknowledgement claims to be for, held against the
    // row that bought the tag it carries. An echo naming a tag we did not send
    // is caught by the attach loop's own count, not here.
    const row = typeof echo.tag === 'string' ? byTag.get(echo.tag) : undefined;
    if (row) {
      if (echo.keyword === undefined) return silent('keyword');
      if (String(echo.keyword).trim().toLowerCase() !== row.keyword.trim().toLowerCase()) {
        return wrong('keyword', echo.keyword, row.keyword);
      }
    }
    if (echo.location_code !== undefined && echo.location_code !== target.locationCode) {
      return wrong('location', echo.location_code, target.locationCode);
    }
    if (
      echo.language_code !== undefined &&
      String(echo.language_code).toLowerCase() !== target.languageCode.toLowerCase()
    ) {
      return wrong('language', echo.language_code, target.languageCode);
    }
    if (echo.device === undefined) return silent('device');
    if (echo.device !== target.device) return wrong('device', echo.device, target.device);
    if (echo.depth === undefined) return silent('depth');
    if (Number(echo.depth) !== depth) return wrong('depth', echo.depth, depth);
  }
  return null;
}

/**
 * Manual §3.4's assertion, and the reason the transport keeps per-task cost.
 * Returns the owner-safe reason, or null when the two agree.
 *
 * The literal assertion — envelope total equals Σ per-task — has a blind
 * spot the manual does not close, because two zeros agree perfectly. An
 * envelope reporting `cost: 0` for 100 tasks it created, each also reporting
 * 0, passes it and writes a legitimate-looking $0 onto the ledger CVL-86's
 * daily stop sums; the tenant is then unbounded by that chunk's real charge
 * for the rest of the day. `task_post` is the one billed call in this seam
 * (manual §3: "task_get and tasks_ready return cost: 0. Count POSTs only"),
 * so a created task with no price on it is a reply we cannot meter, not a
 * free one.
 */
export function costDisagreement(posted: DataForSeoResult<unknown>): string | null {
  if (!posted.taskCostReported) {
    return (
      "the provider's reply did not break the charge down per keyword, so we could not " +
      'check the total it billed'
    );
  }
  if (Math.abs(posted.costUsd - posted.taskCostSumUsd) > COST_AGREEMENT_EPSILON_USD) {
    return "the provider's reply charged one total and its individual keywords add up to another";
  }
  // Last, so that a reply which disagrees with itself is diagnosed by the
  // disagreement rather than by its total. What is left here is the shape the
  // literal assertion cannot see: two figures that match, and both zero.
  //
  // A QUEUED TASK COUNTS AS A CREATED ONE HERE, because everywhere else in
  // this seam it already does: `40601`/`40602` at the POST mean the vendor
  // created the task and put it straight in the queue, its id is written to a
  // row and collected for free for 30 days, and the runner's own rule 5 says
  // "so it is paid for". Reading only `createdTasks` left a POST answering 100
  // tasks at 40602 with `cost: 0` passing every check: $0 onto CVL-86's
  // ledger, 100 paid ids attached, and the owner told the day cost $0.00 "as
  // the providers billed it" over 100 billed tasks.
  return posted.createdTasks.length + posted.pendingTasks.length > 0 && posted.costUsd <= 0
    ? 'the provider said it had started these keyword checks and charged nothing for them, ' +
        'which is not a bill we can record'
    : null;
}

/**
 * MANUAL §1's "#1 TRAP": envelope `20000` with per-task refusals inside it.
 * Record which keywords the vendor refused, with the code AND THE PRICE it
 * refused them at — and take the pre-POST stamp back off only the ones it
 * demonstrably charged nothing for.
 *
 * THE COST IS THE WHOLE TEST, and it used to be read by nobody. A refusal at
 * `cost: 0` is the vendor stating it created nothing for that keyword: the row
 * was not charged for, is not "possibly already bought", and may be bought
 * again. A refusal carrying a NON-ZERO cost says the opposite, and it says it
 * invisibly — its cost is inside the sum §3.4's assertion compares, so the
 * cost check passes, and every other field looks like an ordinary refusal. Lift
 * the stamp on one of those and the next attempt re-POSTs a keyword the vendor
 * is already billing for, which is the double charge this seam exists to
 * prevent, under a report saying nothing was charged.
 *
 * SO A CHARGED REFUSAL IS RECORDED RATHER THAN DROPPED, and that is the half
 * this function got wrong after it started reading the price. Returning 0 kept
 * the stamp — correct — and wrote nothing, so the row ended the day stamped
 * with no task id, which the report can only read as an unknown post: "an
 * earlier check was sent and the provider never answered", about a reply this
 * function had parsed, priced and acted on. The code and the price go down;
 * `refused_cost_usd` beside a live stamp IS the state "the vendor charged us
 * to refuse this keyword", and the owner is told so in those words.
 *
 * A refusal with no numeric cost at all is neither free nor priced: it keeps
 * its stamp too, and its NULL price is what the sentence reads to say we
 * cannot show it was free rather than saying it was.
 *
 * WHICH ROWS, and on what evidence — two answers only:
 *
 *  1. the refusals echoed our `tag`, so the vendor named the keywords. The
 *     echo is measured on the created side and asserted by the drift guard;
 *     the refusal carries the same `data`. Each row then gets ITS OWN code and
 *     ITS OWN price, and its own stamp decision with them.
 *  2. they named none, and the vendor refused exactly as many tasks as came
 *     back without an id — so every unattached row in this chunk was refused.
 *     That arithmetic IS the evidence, and it is evidence about the SET.
 *
 * Anything else and we cannot say which keyword was refused, so nothing is
 * recorded and the report says the outcome of those posts is unknown — which
 * is then true.
 */
export async function recordRefusedTasks(
  db: PgDriver,
  workspaceId: string,
  chunk: readonly RankIntentRow[],
  posted: DataForSeoResult<unknown>,
): Promise<number> {
  const refusals = posted.failedTasks;
  if (refusals.length === 0) return 0;

  const named = refusals.filter(
    (task): task is typeof task & { tag: string } => task.tag !== null,
  );
  if (named.length === refusals.length) {
    return markRankIntentsRefused(
      db,
      workspaceId,
      named.map((task) => ({
        tag: task.tag,
        statusCode: task.statusCode,
        costUsd: task.costUsd,
      })),
    );
  }

  const unattached = chunk.filter((row) => row.taskId === null);
  if (refusals.length !== unattached.length) return 0;
  // Unlabelled: the count pairs the SET, not the individuals — so a price we
  // cannot attribute to a keyword may not be written onto one, and a row we
  // cannot show was free keeps its stamp and stays an unknown post.
  if (!refusals.every((task) => task.costUsd === 0)) return 0;
  const codes = new Set(refusals.map((task) => task.statusCode));
  if (codes.size > 1) {
    // A MIXED SET NAMES NOBODY. Writing the most permanent code onto every row
    // told the owner that three keywords the vendor called weather (40209 IS
    // the 30-concurrent cap this module's own batching predicts hitting) are
    // "not something it can check for this site as set up today" — a claim
    // about their configuration, for rows whose real code says otherwise, and
    // the one claim the per-task code was recorded to stop making. The stamps
    // still come off: every one of these was priced at zero, so the keywords
    // are re-bought on the next attempt and answered properly.
    await clearRankIntentsPosting(
      db,
      workspaceId,
      unattached.map((row) => row.tag),
    );
    return 0;
  }
  return markRankIntentsRefused(
    db,
    workspaceId,
    unattached.map((row) => ({ tag: row.tag, statusCode: refusals[0]!.statusCode, costUsd: 0 })),
  );
}

/**
 * Manual §4.4 — the recovery that makes never-reposting AFFORDABLE. Rows
 * whose task id was lost (or never written, because the POST's reply never
 * arrived) are matched back by the deterministic tag the ready-list echoes.
 * MEASURED 2026-08-15: every `tasks_ready` row carries `id` and `tag`.
 *
 * IT IS NOT WHAT MAKES NEVER-REPOSTING SAFE, and the difference is the whole
 * of the fix around it. `tasks_ready` lists only tasks COMPLETED in the last
 * three days (manual §4), so during the queue's own turnaround — the exact
 * window a lost POST reply lives in — this returns 0 and there is nothing to
 * recover. The safety comes from `post_attempted_at`, stamped before the
 * POST; this only turns an unmeasured keyword back into a measured one once
 * the vendor can finally answer. MEASURED 2026-08-15 in the same session:
 * the sandbox never listed the tasks we had just posted.
 *
 * The ids it writes are marked market-UNVERIFIED: by construction no
 * acknowledgement was ever read for them, so §5(b)'s `device`/`depth` echo
 * was never checked and `collectTask` may not build an affirmative claim on
 * a reply that carries no locale of its own.
 */
export async function reclaimByTag(
  db: PgDriver,
  workspaceId: string,
  rows: RankIntentRow[],
  sleep: (ms: number) => Promise<void>,
): Promise<number> {
  const pending = rows.filter((row) => row.taskId === null);
  if (pending.length === 0) return 0;
  let ready;
  try {
    ready = await withRetry(
      () => dataForSeoGet<{ id?: string; tag?: string }>(TASKS_READY_PATH),
      sleep,
    );
  } catch {
    return 0; // Free and best-effort. Failing to recover is not a failure.
  }
  const idByTag = new Map<string, string>();
  for (const row of ready.results) {
    if (row.id && row.tag) idByTag.set(row.tag, row.id);
  }
  let recovered = 0;
  for (const row of pending) {
    const id = idByTag.get(row.tag);
    if (!id) continue;
    if (await markRankIntentPosted(db, workspaceId, row.tag, id, false)) {
      row.status = 'posted';
      row.taskId = id;
      recovered += 1;
    }
  }
  return recovered;
}

/** Poll the free ready-list, then fall back to the stored id for anything it
 *  never listed. Both calls are free, so the only cost of patience is time. */
export async function collectAll(
  db: PgDriver,
  target: RankBatchTarget,
  depth: number,
  rows: readonly RankIntentRow[],
  sleep: (ms: number) => Promise<void>,
  maxPolls: number,
): Promise<void> {
  const ctx: CollectContext = {
    workspaceId: target.workspaceId,
    targetDomain: target.targetDomain,
    depth,
    locationCode: target.locationCode,
    languageCode: target.languageCode,
    // READ, not carried. The promoted list is the owner's and it can change
    // between the POST and the collection; the runner's copy of it would be
    // whatever was true when the batch started. One query per collection pass.
    competitors: await trackedCompetitorDomains(db, target.workspaceId),
    getFailed: {},
  };
  // Anything holding a task id that has not already settled into an
  // OBSERVATION. A row an earlier attempt recorded as `missing` still has its
  // id, and the vendor still owes us the result we paid for.
  const outstanding = new Map(
    rows
      .filter((row) => row.taskId && row.status !== 'ranked' && row.status !== 'not_seen')
      .map((row) => [row.taskId!, row]),
  );
  const tally = { outstanding: outstanding.size, settledHere: 0, settledElsewhere: 0, earlierMissing: 0, readyFailed: {} as Record<string, number> };

  // CVL-998: A ROW AN EARLIER ATTEMPT ALREADY FILED `missing` GETS ONE FETCH, AND NO WAIT. Its task was finished or
  // read long ago, so the ready-list will not show it again; waiting on it held a resumed day for all 90 polls.
  for (const [id, row] of [...outstanding]) {
    if (row.status !== 'missing') continue;
    tally.earlierMissing += 1;
    if (await collectTask(db, ctx, row, id, sleep)) tally.settledHere += 1;
    outstanding.delete(id);
  }

  // CVL-998: AND A ROW SOMEONE ELSE RECORDED IS LET GO. The Rank tab's own read collects any posted task of the site
  // (seo-rank-poll.mjs), and a task read leaves the vendor's ready-list: the batch waited 90 minutes for it, then
  // fetched it again and wrote over what was stored. Re-read every round; whatever is no longer 'posted' is settled,
  // and the in-memory row takes the stored outcome.
  const letGoOfSettled = async () => {
    if (outstanding.size === 0) return;
    const stored = await db.query<{ tag: string; status: RankIntentRow['status']; position: number | null; result_url: string | null; check_url: string | null }>(
      `SELECT tag, status, position, result_url, check_url FROM seo_rank_intents WHERE workspace_id = $1 AND tag = ANY($2::text[])`,
      [target.workspaceId, [...outstanding.values()].map((row) => row.tag)],
    );
    const byTag = new Map(stored.map((s) => [s.tag, s]));
    for (const [id, row] of [...outstanding]) {
      const s = byTag.get(row.tag);
      if (!s || s.status === 'posted') continue;
      Object.assign(row, { status: s.status, position: s.position, resultUrl: s.result_url, checkUrl: s.check_url });
      outstanding.delete(id);
      tally.settledElsewhere += 1;
    }
  };

  for (let poll = 0; outstanding.size > 0 && poll < maxPolls; poll++) {
    if (poll > 0) await sleep(POLL_EVERY_MS);
    await letGoOfSettled();
    if (outstanding.size === 0) break;
    let ready;
    try {
      ready = await dataForSeoGet<{ id?: string }>(TASKS_READY_PATH);
    } catch (error) {
      // The ready-list is an optimisation; the stored id is truth. Counted, so a pass that never saw it says so.
      tally.readyFailed[failureCode(error)] = (tally.readyFailed[failureCode(error)] ?? 0) + 1;
      continue;
    }
    const readyIds = new Set(ready.results.map((row) => row.id).filter(Boolean));
    for (const [id, row] of [...outstanding]) {
      if (readyIds.has(id) && (await collectTask(db, ctx, row, id, sleep))) {
        outstanding.delete(id);
        tally.settledHere += 1;
      }
    }
  }
  await letGoOfSettled();
  for (const [id, row] of [...outstanding]) {
    if (await collectTask(db, ctx, row, id, sleep)) {
      outstanding.delete(id);
      tally.settledHere += 1;
    }
  }
  // One line a pass: who settled what, and which free calls failed, by code. No task ids; the site by 8 characters.
  if (tally.outstanding > 0) {
    console.log(JSON.stringify({ rankCollect: { workspace: target.workspaceId.slice(0, 8), ...tally, getFailed: ctx.getFailed, left: outstanding.size } }));
  }
}

/** What a failed POST means for the batch, and therefore for the run row. */
export function postFailureStatus(error: unknown): RankBatchStatus {
  if (error instanceof DataForSeoMeteringError) return 'metering_failure';
  if (error instanceof DataForSeoError) {
    if (error.contractDrift) return 'contract_drift';
    if (error.haltTenant) return 'halted_tenant';
  }
  return 'failed';
}
