import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * CVL-96 S8b — the day's rank INTENTS (migration 0044): one row per keyword
 * per day, recording what we meant to measure and what we could honestly say
 * afterwards.
 *
 * Split from `seo-rank.ts` — which holds what a tenant tracks and the
 * staggered window it is tracked in — because this half is one thing: the
 * manual §4 crash-recovery pattern. The deterministic tag, the row shape, and
 * the five statuses that ARE the honesty model rather than bookkeeping.
 *
 * THE STATEMENTS THAT MUTATE THESE ROWS ARE IN `seo-rank-intent-writes.ts`:
 * the stamp written before the POST leaves, the refusal, the task-id
 * write-back and the outcome. Their guards are the never-repost rule itself
 * and are worth reading in one run, without the row shape and three SELECTs
 * in between.
 *
 * THERE IS NO CEILING AND NO LEDGER HERE EITHER. Both already exist in
 * CVL-86: the per-tenant ceiling is `workspaces.operator_daily_cost_cap_usd`
 * and the ledger is `operator_runs.cost_usd`, metered through
 * `addRunCostWithinBudget`.
 */

export const RANK_INTENT_STATUSES = [
  'pending',
  'posted',
  'ranked',
  'not_seen',
  'missing',
] as const;

export type RankIntentStatus = (typeof RANK_INTENT_STATUSES)[number];

export interface RankIntentKey {
  workspaceId: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  depth: number;
  runDate: string;
}

/**
 * The deterministic tag the vendor echoes back — in the POST acknowledgement
 * AND in `tasks_ready` (MEASURED against the sandbox 2026-08-15: every
 * ready-list row carries `tag`). A hash of the inputs and not a UUID for
 * exactly that reason: if the task-id write is lost, the id is recovered by
 * matching this string rather than by reposting and paying twice. 32 hex
 * chars — the vendor's `tag` field caps at 255.
 *
 * The separator is U+001F (unit separator), written as an escape: it cannot
 * occur in a keyword or a locale code, so no two different key tuples can
 * collide by concatenation, and the source file stays plain text.
 */
export function rankIntentTag(key: RankIntentKey): string {
  return createHash('sha256')
    .update(
      [
        key.workspaceId,
        key.keyword,
        String(key.locationCode),
        key.languageCode,
        key.device,
        String(key.depth),
        key.runDate,
      ].join('\x1f'),
    )
    .digest('hex')
    .slice(0, 32);
}

export interface RankIntentRow {
  tag: string;
  keyword: string;
  depth: number;
  /**
   * The day this intent was opened for. It is on the row because a collected
   * reply may be days old — `carriedOverRankIntents` hands back rows bought up
   * to 29 days ago — and anything written FROM that reply (seam 2's competitor
   * sightings) must be dated by the row that bought it, not by the run that
   * happened to collect it. Stamping today's date on a Tuesday SERP would
   * invent a movement between Tuesday and today that nobody observed.
   */
  runDate: string;
  status: RankIntentStatus;
  taskId: string | null;
  position: number | null;
  resultUrl: string | null;
  checkUrl: string | null;
  /**
   * A POST carrying this row has already left, and we never learned what
   * became of it. Together with `taskId === null` that is the ambiguous
   * state: the vendor may hold a paid task for this row, so it may not be
   * bought again — see `markRankIntentsPosting`.
   */
  postAttempted: boolean;
  /**
   * The POST acknowledgement's request echo was read and matched THIS ROW in
   * full — its keyword, its locale tuple, its device and its depth (§5(b), and
   * the keyword because the row→task binding otherwise rests on the vendor
   * echoing our `tag` and nothing checks that echo is RIGHT rather than
   * merely present). False on a row recovered by tag, which has no
   * acknowledgement behind it at all.
   */
  marketVerified: boolean;
  /**
   * The vendor refused this keyword per-task inside an otherwise-OK envelope
   * (manual §1's "#1 trap"), and this is the code it refused with. Null means
   * it did not. The code rather than a flag because the owner sentence splits
   * on it: retryable weather is not a fact about how the site is set up.
   */
  refusedStatusCode: number | null;
  /**
   * WHAT THAT REFUSAL COST. Zero is the ordinary case and is what let the
   * stamp above come off. A number above zero is the vendor billing us for
   * declining the keyword, and NULL is a refusal it priced not at all —
   * neither of which may be reported as free, and both of which keep their
   * stamp. Read together with `postAttempted`, this is the whole state: a
   * stamped row holding a code is a refusal we were charged for or cannot
   * show we were not, and it is NOT an unanswered post.
   */
  refusedCostUsd: number | null;
  /**
   * The domain a position bought on this row is graded against. It lives here
   * because `seo_rank_targets` holds one per workspace and OVERWRITES it, so
   * the option handed to a run is what the tenant tracks now — not what this
   * row was bought for. Null on rows written before the column existed; the
   * caller falls back to the run's own option and says so.
   */
  targetDomain: string | null;
}

interface RawIntentRow {
  tag: string;
  keyword: string;
  depth: number;
  run_date: string;
  status: RankIntentStatus;
  task_id: string | null;
  position: number | null;
  result_url: string | null;
  check_url: string | null;
  post_attempted: boolean;
  market_verified: boolean;
  refused_status_code: number | null;
  refused_cost_usd: number | null;
  target_domain: string | null;
}

const SHAPE = (rows: RawIntentRow[]): RankIntentRow[] =>
  rows.map((r) => ({
    tag: r.tag,
    keyword: r.keyword,
    depth: r.depth,
    runDate: r.run_date,
    status: r.status,
    taskId: r.task_id,
    position: r.position,
    resultUrl: r.result_url,
    checkUrl: r.check_url,
    postAttempted: r.post_attempted,
    marketVerified: r.market_verified,
    refusedStatusCode: r.refused_status_code,
    refusedCostUsd: r.refused_cost_usd,
    targetDomain: r.target_domain,
  }));

// `refused_cost_usd::float8` because `numeric` arrives as a STRING, and a
// price that reaches an owner sentence as "0.0012" > 0 by string comparison is
// the shape of bug this seam exists to stop.
const INTENT_COLUMNS =
  `tag, keyword, depth, run_date::text AS run_date, status, task_id, position, result_url, ` +
  `check_url, ` +
  `(post_attempted_at IS NOT NULL) AS post_attempted, market_verified, refused_status_code, ` +
  `refused_cost_usd::float8 AS refused_cost_usd, target_domain`;

/**
 * Write the day's intent rows and hand back every row for the day — the ones
 * just created AND the ones a previous attempt already posted. That union is
 * the crash-resume state: rows with no task id may be reposted, rows with one
 * are collected for free. Re-running is therefore cheap rather than
 * double-charged.
 */
export async function openRankIntents(
  db: PgDriver,
  opts: {
    workspaceId: string;
    runDate: string;
    depth: number;
    locationCode: number;
    languageCode: string;
    device: string;
    /** The domain a position bought today will be graded against. Stored on
     *  the row because `seo_rank_targets` holds one per workspace and
     *  overwrites it, and a task collected 29 days later must not be graded
     *  against a domain the tenant only started tracking afterwards. */
    targetDomain: string;
    keywords: readonly string[];
  },
): Promise<RankIntentRow[]> {
  // [removed when published: a note that named a real site or a private business detail]
  // sequential round trips in front of a budget gate that had not yet been
  // allowed to refuse — and the gate is the point: nothing may be spent
  // before it, so nothing should be slow before it either. Deduplicated by
  // tag first, so a repeated keyword cannot collide with itself in-statement.
  const byTag = new Map<string, string>();
  for (const keyword of opts.keywords) byTag.set(rankIntentTag({ ...opts, keyword }), keyword);
  if (byTag.size > 0) {
    await db.query(
      `INSERT INTO seo_rank_intents
         (workspace_id, tag, run_date, keyword, location_code, language_code, device, depth,
          target_domain)
       SELECT $1, t.tag, $3::date, t.keyword, $5, $6, $7, $8, $9
         FROM unnest($2::text[], $4::text[]) AS t(tag, keyword)
       ON CONFLICT (workspace_id, tag) DO NOTHING`,
      [
        opts.workspaceId,
        [...byTag.keys()],
        opts.runDate,
        [...byTag.values()],
        opts.locationCode,
        opts.languageCode,
        opts.device,
        opts.depth,
        opts.targetDomain,
      ],
    );
  }
  // CVL-998: ONLY THE ROWS THIS PASS OPENED. The day's rows at this depth also hold other markets' and any Check
  // now's, and the caller posts every one with no task id in ITS market: a lookup another market's pass (or a
  // refused Check now) left unposted was bought here and stored as that market's position.
  const rows = await db.query<RawIntentRow>(
    `SELECT ${INTENT_COLUMNS}
       FROM seo_rank_intents
      WHERE workspace_id = $1 AND run_date = $2::date AND depth = $3 AND tag = ANY($4::text[])
      ORDER BY created_at, keyword`,
    [opts.workspaceId, opts.runDate, opts.depth, [...byTag.keys()]],
  );
  return SHAPE(rows);
}

/**
 * Read back what the day actually holds — the report's source, and what a
 * test must assert against rather than against the runner's own memory.
 *
 * `depth` IS PART OF THE KEY, not a filter for convenience. `openRankIntents`
 * already treats a different depth as a different intent, and manual §5(a)
 * refuses to compare observations taken at different depths — so a report
 * tallied over a depth-agnostic read would render an owner sentence ("N of
 * TOTAL keywords are showing in the top 20") that merges two depths under one
 * label the moment a tenant's depth changes inside a run_date. Omit it only
 * for a diagnostic read of the whole day; any REPORT passes it.
 */
export async function readRankIntents(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
  depth?: number,
): Promise<RankIntentRow[]> {
  return SHAPE(
    await db.query<RawIntentRow>(
      `SELECT ${INTENT_COLUMNS} FROM seo_rank_intents
        WHERE workspace_id = $1 AND run_date = $2::date
          AND ($3::int IS NULL OR depth = $3::int)
        ORDER BY created_at, keyword`,
      [workspaceId, runDate, depth ?? null],
    ),
  );
}

/**
 * How long the vendor keeps a finished task fetchable by its stored id
 * (manual §4). `tasks_ready` lists three days; the id is good for thirty, and
 * the manual calls that asymmetry "the entire crash-recovery story".
 */
export const RANK_RESULT_RETENTION_DAYS = 30;

/**
 * ponytail: how many carried-over rows one run will chase. Each is a free
 * `task_get`, but free is not zero: a tenant with 200 keywords and a bad
 * fortnight would otherwise add thousands of calls to every night's run. The
 * oldest go first — they expire first. The upgrade path, if a tenant ever
 * saturates this, is a dedicated backfill run class, not a bigger number
 * here.
 */
export const CARRIED_OVER_COLLECT_LIMIT = 200;

/**
 * PAID TASK IDS FROM EARLIER DAYS THAT NOTHING ELSE WILL EVER FETCH.
 *
 * A run that ends `ran` lands `published`, which is TERMINAL in CVL-86's
 * state machine — `workerSweep` claims only `scheduled` and `claimRun`'s
 * wider set is ('scheduled','failed','halted_budget'). So the keywords still
 * in the vendor's queue at the poll cutoff were marked `missing`, kept their
 * ids, and were never asked about again: tomorrow's run opens rows under a
 * new `run_date` and reads only that date. The comment promising "a later
 * attempt can still collect it for free" described nothing.
 *
 * This is that later attempt. Scoped to the tenant's CURRENT tuple, because
 * `collectAll` checks one locale and one depth against the reply (§5(a) and
 * §5(b)) — a row bought in a market the tenant has since left keeps its id
 * and waits for a run configured the way it was bought.
 *
 * THE TARGET DOMAIN IS PART OF THAT TUPLE and was the one piece of it the row
 * did not carry. `rankOf` grades the SERP against a domain, `seo_rank_targets`
 * holds exactly one per workspace and overwrites it, so a row bought weeks ago
 * was being graded against whatever the tenant tracks today — which produces
 * "not seen in the top 20" about a site that was never looked for. Rows
 * written before the column existed carry NULL and drop out here, which is the
 * honest direction: we cannot say which domain they were bought for.
 */
export async function carriedOverRankIntents(
  db: PgDriver,
  opts: {
    workspaceId: string;
    /** Today's run_date. Only rows STRICTLY BEFORE it are carried over. */
    beforeRunDate: string;
    depth: number;
    locationCode: number;
    languageCode: string;
    device: string;
    targetDomain: string;
  },
): Promise<RankIntentRow[]> {
  return SHAPE(
    await db.query<RawIntentRow>(
      `SELECT ${INTENT_COLUMNS} FROM seo_rank_intents
        WHERE workspace_id = $1
          AND run_date < $2::date
          AND run_date >= $2::date - $3::int
          AND task_id IS NOT NULL
          AND status NOT IN ('ranked', 'not_seen')
          AND depth = $4 AND location_code = $5 AND language_code = $6 AND device = $7
          AND target_domain = $8
        ORDER BY run_date, keyword
        LIMIT $9`,
      [
        opts.workspaceId,
        opts.beforeRunDate,
        RANK_RESULT_RETENTION_DAYS,
        opts.depth,
        opts.locationCode,
        opts.languageCode,
        opts.device,
        opts.targetDomain,
        CARRIED_OVER_COLLECT_LIMIT,
      ],
    ),
  );
}
