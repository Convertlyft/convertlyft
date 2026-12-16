// #7 (app touch-ups 2026-10-11; migration 0272) — "Running… we'll let you know when it's done."
//
// The press is where that promise is made, so the press is where the person is written onto the job:
// the verified account's id (handleAction in seo-server.mjs passes `authz.account.userId`), never
// anything the request body carries. The 5-minute watch sweep (apps/connect-server/lib/notify-jobs.ts)
// reads it back when the job ends and writes the bell item.
//
//   make-brief     the brief, while it is still being made (a brief that answered at once needs no promise)
//   run-audit,     the crawl the press started, by the crawler's run id
//   run-list-audit
//   run-rank-now   the searches the press sent today
//   refresh-backlinks  finishes inside the press, so its bell item is written here — a refusal
//                      from the provider, or a handler that threw, is a "didn't finish" item
//
// BEST-EFFORT AND NEVER FATAL: the action already answered; a failure here is logged, never thrown.
import { randomUUID } from 'node:crypto';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

const THREW = 'Something went wrong at our end before the provider answered, so nothing was stored. Press Check now to try again.';

/** A refresh that ran: refreshed, unreadable, a provider refusal (actionFailureResult) or a throw.
 *  A budget refusal before anything ran (`{ status, body }`) is said on screen and is not a job. */
async function backlinksItem(q, ws, userId, result, error) {
  const refreshed = !error && result?.status === 'refreshed';
  const ranAndFailed = Boolean(error) || result?.status === 'unreadable' || (result?._status >= 400 && result?.error);
  if (!refreshed && !ranAndFailed) return;
  await q(
    `insert into notifications (workspace_id, recipient_id, kind, title, detail, link, failed, dedupe_key)
     values ($1, $2, 'backlinks', $3, $4, $5, $6, $7)
     on conflict (recipient_id, dedupe_key) do nothing`,
    [ws, userId,
      refreshed ? 'Backlinks refreshed' : "Backlinks refresh didn't finish",
      refreshed ? 'The new counts are in Backlinks.' : error ? THREW : String(result?.reason ?? 'The provider did not answer with the counts.'),
      `#/seo?view=backlinks&ws=${ws}`, !refreshed, `backlinks:${ws}:${randomUUID()}`]);
}

/**
 * @param {{ query(sql: string, params?: unknown[]): Promise<unknown> }} pool
 * @param {{ ws: string, action: string, result?: object | null, error?: unknown, userId?: string | null, body?: object | null }} args
 */
export async function noteNotifyRequest(pool, { ws, action, result = null, error = null, userId, body = null }) {
  if (!userId) return;
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));
  try {
    if (action === 'refresh-backlinks') {
      await backlinksItem(q, ws, userId, result, error);
      return;
    }
    if (error) return; // the other jobs that threw never started, so there is nothing to wait for
    if (action === 'make-brief' || action === 'brief-retry') {
      if (!result?.briefId || !['queued', 'crawling'].includes(result.status)) return;
      // Appended, never replaced: a second presser joins the first. A brief already told about its
      // last finish starts a fresh promise (notified_at back to null).
      await q(`update seo_briefs
                  set notify_requested_by = case when $3::uuid = any(notify_requested_by) and notified_at is null
                                                 then notify_requested_by
                                                 when notified_at is not null then array[$3::uuid]
                                                 else array_append(notify_requested_by, $3::uuid) end,
                      -- "Email me when it's done" (0414) rides the same press; a finished brief's old list starts over.
                      notify_email_requested_by = case when notified_at is not null then '{}'::uuid[] else notify_email_requested_by end
                                                  || case when $4 and not ($3::uuid = any(notify_email_requested_by) and notified_at is null)
                                                          then array[$3::uuid] else '{}'::uuid[] end,
                      notified_at = null, notify_claimed_at = null
                where workspace_id = $1 and id = $2`, [ws, result.briefId, userId, body?.email === true]);
    } else if (action === 'run-audit' || action === 'run-list-audit' || action === 'recheck-issue') {
      if (result?.status !== 'started' || !result.taskId) return;
      await q(`update seo_audit_runs set notify_requested_by = $3 where workspace_id = $1 and task_id = $2`, [ws, String(result.taskId), userId]);
    } else if (action === 'run-rank-now') {
      if (result?.status !== 'started') return;
      // Only the pressed market's searches: a scheduled run of another market posting in the same
      // minutes is not this person's press.
      // The room posts snake_case (RankTracking.jsx: location_code, language_code, device); MCP may send camelCase.
      const loc = Number(body?.location_code ?? body?.locationCode) || null;
      const lang = body?.language_code ?? body?.languageCode;
      await q(`update seo_rank_intents set notify_requested_by = $2
                where workspace_id = $1 and run_date = current_date and notify_requested_by is null
                  and post_attempted_at > now() - interval '10 minutes'
                  and ($3::int is null or location_code = $3)
                  and ($4::text is null or language_code = $4)
                  and ($5::text is null or device = $5)`,
      [ws, userId, loc, lang ? String(lang) : null, body?.device ? String(body.device) : null]);
    }
  } catch (error) {
    console.error(`[notify] ${action} for ${ws}: could not note who asked:`, String(error?.message ?? error).slice(0, 200));
  }
}

/**
 * "Email me when it's done" on its own (the tick while a brief runs, or on one nobody pressed): the
 * verified viewer only, added or removed; idempotent. Refused once the brief has been told about
 * (notified_at): that finish has already gone out. Answers the viewer's new state.
 * @param {{ query(sql: string, params?: unknown[]): Promise<unknown> }} pool
 */
export async function setBriefEmail(pool, ws, body, userId) {
  if (!userId) return { _status: 403, error: 'forbidden' };
  if (typeof body?.on !== 'boolean') return { _status: 400, error: 'bad_request', reason: 'on must be true or false' };
  const [b] = rowsOf(await pool.query(
    `update seo_briefs
        set notify_email_requested_by = case when $4 then array_append(array_remove(notify_email_requested_by, $3::uuid), $3::uuid)
                                             else array_remove(notify_email_requested_by, $3::uuid) end
      where workspace_id = $1 and id::text = $2 and notified_at is null
      returning $3::uuid = any(notify_email_requested_by) as on`, [ws, String(body.briefId ?? ''), userId, body.on]));
  if (b) return { notifyEmailViewer: Boolean(b.on) };
  const [exists] = rowsOf(await pool.query(`select 1 from seo_briefs where workspace_id = $1 and id::text = $2`, [ws, String(body.briefId ?? '')]));
  return exists ? { _status: 409, error: 'already_notified', reason: 'This brief is done and its news has gone out. Press it again to be told about the next one.' }
    : { _status: 404, error: 'not_found' };
}

