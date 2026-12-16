/**
 * CVL-603 (epic CVL-599 S3; migration 0535) — A FREE SCAN'S "MARKED FIXED BY YOU" TICKS, CARRIED INTO THE ACCOUNT.
 *
 * The free page kept the visitor's ticks in their browser until the toggle left it (5 Nov); a browser may still hold them. After sign-up the SEO
 * room's ScanClaim sends them with the claim (claim-scan, seo-actions-audit.mjs) as `marked_fixed`. Each one that is
 * an issue of the claimed scan waits in todo_premarks until syncTodos sees that to-do
 * (packages/db/src/todos.ts), which enters it as fix_claimed: the owner's claim, never confirmed fixed.
 */

/** The most ticks one claim carries (a free scan names far fewer to-dos). */
export const TICKS_MAX = 100;
const TICK_ID = /^[a-z0-9-]{1,80}$/;
const TICKS_REFUSED = 'Those marks are not a list of to-dos from this scan, so none was kept.';

/** The claim's `marked_fixed`: null when it sent none, `{ ids }` when every one is a crawler issue id, else refused
 *  whole (the claim itself goes on). */
export function ticksOf(body) {
  const raw = body?.marked_fixed;
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return null;
  if (!Array.isArray(raw) || raw.length > TICKS_MAX || !raw.every((id) => typeof id === 'string' && TICK_ID.test(id))) {
    return { refused: TICKS_REFUSED };
  }
  return { ids: [...new Set(raw)] };
}

/**
 * Keep the ticks against this scan's own issues: `issues` (the crawler's, on a fresh claim) or the copy this workspace
 * already holds (a claim already made, by the OAuth callback or an earlier tab). Returns what the claim answer says.
 */
export async function keepScanTicks(pool, { ws, scanId, ticks, issues, caller = null }) {
  if (ticks === null) return {};
  if (ticks.refused) return { marks_refused: ticks.refused };
  // A tick becomes an "I fixed it" mark, which takes "Tasks & recommendations" (connect-server todo-routes.ts), not
  // only the claim's "Use AI & paid scans": a seat without it claims the scan without its ticks; a caller with no
  // verified seat (the OAuth callback, which sends none) keeps none (review of #1891).
  // A database error costs the ticks, never the claim: it sits between the copy and the free follow-up crawl, and a
  // throw there left the copy without its crawl, and every later claim "already claimed" (review of #1891).
  try {
    if (typeof caller?.tasks !== 'function' || !(await caller.tasks()).ok) return {};
    return await keep(pool, { ws, scanId, ticks, issues });
  } catch (error) {
    console.error(`[cvl-claim-ticks] ticks for ${scanId} not kept:`, error?.message ?? error);
    return {};
  }
}

async function keep(pool, { ws, scanId, ticks, issues }) {
  let list = issues;
  if (!Array.isArray(list)) {
    const { rows } = await pool.query(
      `select summary from seo_audit_runs where workspace_id = $1 and claimed_scan_id = $2`, [ws, scanId]);
    list = Array.isArray(rows?.[0]?.summary?.issues) ? rows[0].summary.issues : [];
  }
  const own = new Set(list.map((i) => String(i?.issueId ?? i?.id ?? '')));
  const keep = ticks.ids.filter((id) => own.has(id));
  if (keep.length > 0) {
    await pool.query(
      `insert into todo_premarks (workspace_id, problem_key, mark, source, scan_id)
       select $1, 'insight:seo:defect:' || id, 'fix_claimed', 'free-scan', $2 from unnest($3::text[]) id
       on conflict do nothing`, [ws, scanId, keep]);
  }
  return { marks: keep.length };
}
