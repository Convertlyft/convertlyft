import type { PgDriver } from './driver';

/**
 * CVL-96 S8b — WRITING to the day's rank intents (migrations 0044/0046/0047).
 *
 * Split from `seo-rank-intents.ts`, which reads them. The two halves have
 * different subjects and only one of them is dangerous: every statement here
 * carries a guard that is load-bearing rather than defensive — `task_id IS
 * NULL` is what stops a paid task being bought twice, and `post_attempted_at`
 * is what stops a POST whose reply was lost being sent again. They are worth
 * reading together, without the row shape and the three SELECTs in between.
 */

/**
 * STAMP THE ROWS BEFORE THE POST LEAVES. This is the half of manual §4 the
 * manual itself does not spell out, and without it the never-repost rule has
 * a hole exactly the width of the vendor's queue.
 *
 * §4.4 says a lost task-id write is recovered from `tasks_ready` by the
 * deterministic tag. But `tasks_ready` lists only tasks COMPLETED in the last
 * three days, and the standard queue takes ~5 minutes on average against a
 * 45-minute target — so for the whole window a lost POST reply lives in, the
 * ready-list is empty and recovers nothing. A next attempt reading only
 * `task_id IS NULL` would buy all of it again.
 *
 * So the intent row records that we tried. `task_id IS NULL` alone is no
 * longer evidence the vendor never took the task; `task_id IS NULL AND
 * post_attempted_at IS NULL` is.
 */
export async function markRankIntentsPosting(
  db: PgDriver,
  workspaceId: string,
  tags: readonly string[],
): Promise<string[]> {
  if (tags.length === 0) return [];
  // AND THE REFUSAL COMES OFF. A row we are posting again is one an earlier
  // attempt was refused for and the vendor has since been asked afresh; a
  // refusal left behind would be reported as today's outcome for a keyword
  // whose outcome is now this POST's.
  //
  // CVL-1039: A CLAIM, NOT A STAMP. The caller read these rows unstamped a
  // moment ago, but another live process on the same run day (a hung attempt
  // the dead-man closed, and the sweep's re-take of it) may have read them
  // too. Only the rows this statement moves from unstamped to stamped are
  // this caller's to buy; it posts exactly those tags and no others.
  const rows = await db.query<{ tag: string }>(
    `UPDATE seo_rank_intents
        SET post_attempted_at = now(), refused_status_code = NULL, refused_cost_usd = NULL
      WHERE workspace_id = $1 AND tag = ANY($2::text[]) AND task_id IS NULL AND post_attempted_at IS NULL
      RETURNING tag`,
    [workspaceId, tags],
  );
  return rows.map((r) => r.tag);
}

/**
 * The vendor refused these keywords PER TASK inside an otherwise-OK envelope
 * — manual §1's "#1 trap" — and this is where that fact stops being something
 * the runner merely remembers. The code it refused with travels too, because
 * the owner sentence splits on it (weather vs. this tenant's configuration)
 * and a sentence composed from a code nobody stored is the shape of failure
 * this seam keeps repeating.
 *
 * THE PRICE TRAVELS WITH THE CODE AND IT DECIDES THE STAMP, per row, in this
 * one statement. A refusal the vendor priced at zero created nothing: its
 * stamp comes off and the keyword may be bought again. A refusal priced above
 * zero — or priced not at all — may be a task the vendor is billing for, so
 * its stamp stays on. Both still record the code and the price, because a
 * charged refusal that recorded nothing left the row looking exactly like a
 * POST the provider never answered, and the report said so in those words
 * about a reply we had read.
 *
 * Costs cross as text and are cast, so a NULL price stays NULL rather than
 * becoming a zero the sentence would report as free.
 */
export async function markRankIntentsRefused(
  db: PgDriver,
  workspaceId: string,
  refusals: ReadonlyArray<{ tag: string; statusCode: number; costUsd: number | null }>,
): Promise<number> {
  if (refusals.length === 0) return 0;
  const rows = await db.query<{ tag: string }>(
    `UPDATE seo_rank_intents AS i
        SET refused_status_code = r.status_code,
            refused_cost_usd = r.cost_usd::numeric,
            post_attempted_at =
              CASE WHEN r.cost_usd::numeric = 0 THEN NULL ELSE i.post_attempted_at END
       FROM unnest($2::text[], $3::int[], $4::text[]) AS r(tag, status_code, cost_usd)
      WHERE i.workspace_id = $1 AND i.tag = r.tag AND i.task_id IS NULL
      RETURNING i.tag`,
    [
      workspaceId,
      refusals.map((r) => r.tag),
      refusals.map((r) => r.statusCode),
      refusals.map((r) => (r.costUsd === null ? null : String(r.costUsd))),
    ],
  );
  return rows.length;
}

/**
 * Take the stamp back off, and ONLY on the one answer that justifies it: an
 * envelope-level refusal, in which the vendor states it created nothing and
 * charged nothing. Anything else — a 502, a timeout, a reply whose cost we
 * could not read — leaves the stamp on, because the tasks may exist.
 *
 * Refusing to clear here would be its own failure, the mirror of the double
 * charge: keywords stranded unmeasured for the rest of the day over a charge
 * that never happened.
 */
export async function clearRankIntentsPosting(
  db: PgDriver,
  workspaceId: string,
  tags: readonly string[],
): Promise<void> {
  if (tags.length === 0) return;
  await db.exec(
    `UPDATE seo_rank_intents SET post_attempted_at = NULL
      WHERE workspace_id = $1 AND tag = ANY($2::text[]) AND task_id IS NULL`,
    [workspaceId, tags],
  );
}

/**
 * Write the vendor's task id back. The one guard is `task_id IS NULL`, and
 * it is the guard that matters: a row already holding an id must never be
 * reposted, because that is what double-charges. The row's STATUS is not
 * part of the guard — a row this day already reported as `missing` (a POST
 * whose reply never arrived) still has no id, and recovering its id from
 * `tasks_ready` on the next attempt is precisely how the manual §4.4 avoids
 * paying for it twice.
 *
 * `marketVerified` travels with the id because the two are written by two
 * different paths with different evidence behind them: the POST path has
 * read the request echo (§5(b) — the only place `device` and `depth` appear
 * at all), the tag-recovery path has read nothing.
 */
export async function markRankIntentPosted(
  db: PgDriver,
  workspaceId: string,
  tag: string,
  taskId: string,
  marketVerified: boolean,
): Promise<boolean> {
  const rows = await db.query<{ tag: string }>(
    `UPDATE seo_rank_intents SET status = 'posted', task_id = $3, market_verified = $4
      WHERE workspace_id = $1 AND tag = $2 AND task_id IS NULL
      RETURNING tag`,
    [workspaceId, tag, taskId, marketVerified],
  );
  return rows.length > 0;
}

export type RankOutcome =
  | {
      status: 'ranked';
      position: number;
      url: string | null;
      checkUrl: string | null;
      /** Distinct SERP block types on the page this was read from (migration
       *  0108). Undefined = not recorded, which is not the same as none. */
      itemTypes?: readonly string[];
      /** The "people also ask" questions on that same page (S24, migration
       *  0176). Read from a reply already bought, never bought for. */
      questions?: readonly string[];
    }
  | {
      status: 'not_seen';
      checkUrl: string | null;
      itemTypes?: readonly string[];
      questions?: readonly string[];
    }
  | { status: 'missing' };

/**
 * Land what the SERP actually said. `not_seen` and `missing` are different
 * facts and the caller must have already decided which: absent within a
 * depth we paid for is an observation; a refused task, a SERP that did not
 * parse or a reply from the wrong market is our failure, and calling any of
 * them "not seen" would put a claim about the tenant's site into a report
 * sourced from our own broken call.
 */
export async function recordRankOutcome(
  db: PgDriver,
  workspaceId: string,
  tag: string,
  outcome: RankOutcome,
): Promise<void> {
  await db.query(
    `UPDATE seo_rank_intents
        SET status = $3,
            position = $4,
            result_url = $5,
            check_url = $6,
            -- COALESCE, not overwrite: a later run that could not parse the
            -- page must not erase what an earlier one saw on it.
            serp_item_types = coalesce($7, serp_item_types),
            -- Same COALESCE, same reason: a later run that could not parse
            -- the page must not erase the questions an earlier one read.
            serp_questions = coalesce($8, serp_questions),
            observed_at = now()
      WHERE workspace_id = $1 AND tag = $2`,
    [
      workspaceId,
      tag,
      outcome.status,
      outcome.status === 'ranked' ? outcome.position : null,
      outcome.status === 'ranked' ? outcome.url : null,
      outcome.status === 'missing' ? null : outcome.checkUrl,
      outcome.status === 'missing' || !outcome.itemTypes?.length
        ? null
        : [...outcome.itemTypes],
      outcome.status === 'missing' || !outcome.questions?.length
        ? null
        : [...outcome.questions],
    ],
  );
}

/** Every keyword this run could not resolve, recorded as MISSING in one
 *  statement — the manual is explicit that a tenant whose pull stopped has
 *  not had a quiet week. Depth-scoped for the same reason as the read above:
 *  a run at one depth has no standing to declare another depth's rows
 *  unmeasured. CVL-998: and scoped to `tags`, the rows this pass opened: a
 *  pass has no standing over another market's, or a Check now's, either.
 *  Returns how many rows it moved. */
export async function markRankIntentsMissing(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
  depth: number | undefined,
  tags: readonly string[],
): Promise<number> {
  const rows = await db.query<{ tag: string }>(
    `UPDATE seo_rank_intents
        SET status = 'missing', position = NULL, result_url = NULL, observed_at = now()
      WHERE workspace_id = $1 AND run_date = $2::date
        AND ($3::int IS NULL OR depth = $3::int)
        AND tag = ANY($4::text[])
        AND status IN ('pending', 'posted')
      RETURNING tag`,
    [workspaceId, runDate, depth ?? null, tags],
  );
  return rows.length;
}
