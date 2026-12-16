// CVL-461 S10 — "I fixed it" on a crawl to-do re-checks its issue now (S9, seo-recheck.mjs) and the verdict moves the
// to-do (packages/db/src/todos-confirm.ts confirmFromRecheck, handed in by the door: this file is plain ESM). Behind
// seo_todo_confirm_from_recheck (default OFF), and S9's own seo_recheck_v2: off, the claim waits for the next crawl as
// before. Used by the dashboard's mark (connect-server todo-routes.ts) and cvl_todo_mark (MCP; REST redirects there).
import { recheckIssue } from './seo-recheck.mjs';

export const CONFIRM_FROM_RECHECK_FLAG = 'seo_todo_confirm_from_recheck';

/**
 * null when nothing was re-checked (a flag off, not a crawl to-do, a re-check that could not run); else the re-check
 * row's verdict and what it did to the to-do: { taskId, counts, pageCount, checkedAt, outcome }.
 */
export async function recheckClaim(ctx, ws, { todoId, issueId }, confirm) {
  const { pool } = ctx;
  if (!issueId || !ctx.isFlagOn || !(await ctx.isFlagOn(pool, CONFIRM_FROM_RECHECK_FLAG))) return null;
  // No list-crawl fallback here: a claim with no re-check waits for the next crawl, as before.
  const press = await recheckIssue(ctx, ws, { issueId, urls: [] }, async () => null);
  if (!press?.taskId) return null;
  const [row] = (await pool.query(`select status, summary from seo_audit_runs where workspace_id = $1 and task_id = $2`, [ws, press.taskId])).rows;
  const r = row?.summary?.recheck;
  if (row?.status !== 'done' || !r?.counts || !r.checkedAt) return { taskId: press.taskId, outcome: { state: 'unchanged', why: 'no_verdict' }, reason: row?.summary?.reason ?? null };
  const outcome = await confirm({ issueId, checkedAt: r.checkedAt, counts: r.counts, pageCount: Number(r.pageCount ?? 0),
    pages: Array.isArray(r.pages) ? r.pages : [] });
  return { taskId: press.taskId, counts: r.counts, pageCount: Number(r.pageCount ?? 0), checkedAt: r.checkedAt, outcome };
}
