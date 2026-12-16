/**
 * CVL-461 S10 — "I FIXED IT" CLOSES THE TO-DO. No crawl to-do has ever been confirmed (A4): confirming one waited for
 * a new full crawl and then the insight run. With seo_todo_confirm_from_recheck on, "I fixed it" on a crawl to-do
 * starts S9's re-check of that issue (apps/web/seo-recheck.mjs), and its verdict moves the to-do here:
 *
 *   - CONFIRMED FIXED (verified_at = the re-check's time) only when the to-do is fix_claimed, the verdict is for its
 *     issue, newer than the claim, every one of the issue's pages was re-read (none not reached, none left out by a
 *     cap), and none still shows it (owner D6: never "fixed" without a re-check);
 *   - otherwise it stays fix_claimed and the answer says how far it got ("Fixed on 3 of 40").
 *
 * It touches this one to-do only: never syncTodos, never another to-do's state. On the next insight run a confirmed
 * problem seen again becomes came_back (todos.ts nextState), and one not seen stays confirmed — the existing machinery.
 */
import type { PgDriver } from './driver';
import { deliberateKind } from './insight/page-intent';

export const CONFIRM_FROM_RECHECK_FLAG = 'seo_todo_confirm_from_recheck';

/** The crawler issue a crawl to-do is about (rules-seo-crawl.ts stableKey `seo:defect:<issue>`), or null. */
export function crawlIssueOf(problemKey: string | null | undefined): string | null {
  const m = /^insight:seo:defect:(.+)$/.exec(String(problemKey ?? ''));
  return m ? m[1]! : null;
}

export interface RecheckVerdict {
  issueId: string;
  /** When the re-check read the pages (ISO). */
  checkedAt: string;
  counts: { checked: number; fixed: number; stillThere: number; notReached: number };
  /** How many pages the crawl stored the issue on: a re-check that read fewer (a cap) cannot confirm it. */
  pageCount: number;
  /** The per-page verdicts (S9), so the pages the to-do sets aside are judged as the to-do counts them. */
  pages?: ReadonlyArray<{ url: string; verdict: string }>;
}

/**
 * The verdict over the pages the to-do counts: a cart, checkout, account or search page is set aside as deliberate
 * (crawl-digest.ts, set-aside.js — the same page-intent rule), so the issue still on one does not keep the to-do open.
 */
function withoutSetAside(v: RecheckVerdict): RecheckVerdict {
  if (!v.pages?.length) return v;
  const aside = v.pages.filter((p) => deliberateKind(p.url));
  if (aside.length === 0) return v;
  const kept = v.pages.filter((p) => !deliberateKind(p.url));
  const n = (verdict: string) => kept.filter((p) => p.verdict === verdict).length;
  return { ...v, pages: kept, pageCount: Math.max(0, v.pageCount - aside.length),
    counts: { checked: kept.length, fixed: n('fixed'), stillThere: n('still-there'), notReached: n('not-reached') } };
}

export type ConfirmOutcome =
  | { state: 'confirmed_fixed'; verifiedAt: string }
  | { state: 'fix_claimed'; fixed: number; of: number; why: 'still_there' | 'not_reached' | 'not_all_read' }
  | { state: 'unchanged'; why: 'not_claimed' | 'other_issue' | 'older_than_claim' | 'no_such_todo' };

export async function confirmFromRecheck(db: PgDriver, ws: string, todoId: string, verdict: RecheckVerdict): Promise<ConfirmOutcome> {
  const v = withoutSetAside(verdict);
  // `claim` is the column to the microsecond in a fixed UTC form (whatever the session's DateStyle), for the guard;
  // `claimed_at` the same at milliseconds, for the comparison.
  const [row] = await db.query<{ status: string; problem_key: string; claimed_at: string | null; claim: string | null }>(
    `select status, problem_key, to_char(claimed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') claimed_at,
            to_char(claimed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') claim
       from todos where workspace_id = $1 and id = $2`, [ws, todoId]);
  if (!row) return { state: 'unchanged', why: 'no_such_todo' };
  if (row.status !== 'fix_claimed') return { state: 'unchanged', why: 'not_claimed' };
  if (crawlIssueOf(row.problem_key) !== v.issueId) return { state: 'unchanged', why: 'other_issue' };
  if (row.claimed_at && Date.parse(v.checkedAt) < Date.parse(row.claimed_at)) return { state: 'unchanged', why: 'older_than_claim' };
  const of = Math.max(v.pageCount, v.counts.checked);
  const day = v.checkedAt.slice(0, 10);
  if (v.counts.stillThere > 0) {
    // Owner D6: "Still detected on the <date> re-check" keeps it open. Stored, not shown yet (verify_note, 0378).
    await db.exec(`update todos set verify_note = $3 where workspace_id = $1 and id = $2 and status = 'fix_claimed'
                     and claimed_at is not distinct from $4::timestamptz`, [ws, todoId, `Still detected on the ${day} re-check`, row.claim]);
    return { state: 'fix_claimed', fixed: v.counts.fixed, of, why: 'still_there' };
  }
  if (v.counts.notReached > 0) return { state: 'fix_claimed', fixed: v.counts.fixed, of, why: 'not_reached' };
  // An unknown page count (0) never confirms: the re-check cannot show it read every page.
  if (v.pageCount <= 0 || v.counts.checked < v.pageCount || v.counts.checked === 0) return { state: 'fix_claimed', fixed: v.counts.fixed, of, why: 'not_all_read' };
  // Guarded on the claim it read: a mark made meanwhile (an undo, a new claim) is not overwritten.
  const [done] = await db.query<{ id: string }>(
    `update todos set status = 'confirmed_fixed', verified_at = $3::timestamptz, status_changed_at = now(),
            verify_note = 'No longer detected on the ' || $5 || ' re-check'
      where workspace_id = $1 and id = $2 and status = 'fix_claimed'
        and claimed_at is not distinct from $4::timestamptz
      returning id`, [ws, todoId, v.checkedAt, row.claim, day]);
  return done ? { state: 'confirmed_fixed', verifiedAt: v.checkedAt } : { state: 'unchanged', why: 'not_claimed' };
}

/** The door's re-check (apps/web/todo-recheck.mjs recheckClaim), handed in: packages/db does not import the apps. */
type RecheckClaim = (
  ctx: { pool: { query: (sql: string, p?: unknown[]) => Promise<{ rows: any[] }> }; env: Record<string, string | undefined>; isFlagOn?: (db: unknown, name: string) => Promise<boolean> },
  ws: string, todo: { todoId: string; issueId: string | null }, confirm: (v: RecheckVerdict) => Promise<ConfirmOutcome>,
) => Promise<unknown>;

/** A crawl to-do's claim, re-checked now and confirmed when every page is clean; null when it is not a crawl to-do. */
export async function claimRecheck(
  db: PgDriver, ws: string, todoId: string,
  deps: { recheckClaim: RecheckClaim; isFlagOn: (db: unknown, name: string) => Promise<boolean>; env: Record<string, string | undefined> },
): Promise<unknown> {
  const [row] = await db.query<{ problem_key: string }>('select problem_key from todos where workspace_id = $1 and id = $2', [ws, todoId]);
  const issueId = crawlIssueOf(row?.problem_key);
  if (!issueId) return null;
  const pool = { query: async (sql: string, p?: unknown[]) => ({ rows: await db.query<any>(sql, p as never) }) };
  // Flags read on the long-lived driver (its 30 s cache and statement cap), not on this call's wrapper.
  return deps.recheckClaim({ pool, env: deps.env, isFlagOn: (_p, name) => deps.isFlagOn(db, name) }, ws, { todoId, issueId },
    (v) => confirmFromRecheck(db, ws, todoId, v));
}

/**
 * CVL-461 S21 — A FIX THE NEXT CRAWL CREDITS CLOSES THE TO-DO, through the same transition. For each compared crawl
 * not yet looked at (its changes answer carries no todosConfirmedAt), each crawl to-do of its site that is
 * fix_claimed is confirmed when the crawl credits the fix on every page the crawl before it had the issue on — the
 * site's own change (cause 'site', or none from before the crawler said), never our checker's — and the crawl no
 * longer has the issue at all. A part-fix leaves it claimed, as a part re-check does. Behind S10's flag; returns how
 * many it confirmed.
 */
export async function confirmFromCrawls(db: PgDriver, opts: { isFlagOn: (db: PgDriver, name: string) => Promise<boolean> }): Promise<number> {
  if (!(await opts.isFlagOn(db, CONFIRM_FROM_RECHECK_FLAG))) return 0;
  const runs = await db.query<{ id: string; ws: string; finished_at: string; base_id: string | null }>(
    `select id, workspace_id as ws, to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as finished_at,
            changes ->> 'baseRunId' as base_id
       from seo_audit_runs
      where status = 'done' and source <> 'list' and changes ->> 'state' = 'compared' and changes ->> 'todosConfirmedAt' is null
        and finished_at > now() - interval '14 days'
      order by finished_at limit 50`);
  let confirmed = 0;
  for (const run of runs) {
    const todos = await db.query<{ id: string; problem_key: string }>(
      `select id, problem_key from todos where workspace_id = $1 and status = 'fix_claimed' and problem_key like 'insight:seo:defect:%'`, [run.ws]);
    for (const t of todos) {
      const issueId = crawlIssueOf(t.problem_key);
      if (!issueId || !run.base_id) continue;
      const [facts] = await db.query<{ before: number | null; still: boolean; credited: number }>(
        `select (select coalesce((i ->> 'pageCount')::int, jsonb_array_length(coalesce(i -> 'samples', '[]'::jsonb)))
                   from seo_audit_runs b, jsonb_array_elements(case when jsonb_typeof(b.summary -> 'issues') = 'array' then b.summary -> 'issues' else '[]'::jsonb end) i
                  where b.id::text = $3 and b.workspace_id = $1 and coalesce(i ->> 'issueId', i ->> 'id') = $4 limit 1) as before,
                exists (select 1 from seo_audit_runs h, jsonb_array_elements(case when jsonb_typeof(h.summary -> 'issues') = 'array' then h.summary -> 'issues' else '[]'::jsonb end) i
                         where h.id = $2 and coalesce(i ->> 'issueId', i ->> 'id') = $4) as still,
                (select count(*)::int from seo_change_alerts a where a.run_id = $2 and a.issue_id = $4
                   and a.change = 'no_longer_detected' and (a.cause is null or a.cause = 'site')) as credited`,
        [run.ws, run.id, run.base_id, issueId]);
      const before = Number(facts?.before ?? 0);
      if (!facts || facts.still || before <= 0) continue;
      const out = await confirmFromRecheck(db, run.ws, t.id, {
        issueId, checkedAt: run.finished_at, pageCount: before,
        counts: { checked: facts.credited, fixed: facts.credited, stillThere: 0, notReached: Math.max(0, before - facts.credited) },
      });
      if (out.state === 'confirmed_fixed') confirmed++;
    }
    await db.exec(`update seo_audit_runs set changes = jsonb_set(changes, '{todosConfirmedAt}', to_jsonb(now())) where id = $1`, [run.id]);
  }
  return confirmed;
}
