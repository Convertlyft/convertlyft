// Owner 2026-10-19: "Try again" on a brief whose suggestions could not be written writes just them again
// (one model pass under the brief's lease), never the whole brief. Split out of seo-room-actions.mjs (500-line rule).
import { allowanceRefusal, countedThisMonth, inTransaction, lockAllowance } from './seo-allowances.mjs';

/** pp1089: Try again on failed suggestions, per brief per UTC day (each press is one model pass, ours to pay). */
export const PRESSES_PER_DAY = 3;

/** The select column make-brief reads the day's press count with (0 on a new UTC day). */
export const PRESSES_TODAY = `case when suggestions->>'pressDay' = to_char(now() at time zone 'utc', 'YYYY-MM-DD')
                                   then coalesce((suggestions->>'presses')::int, 0) else 0 end as presses_today`;

/**
 * One press of Try again on `fresh` (a brief whose suggestions failed). pp1089 (Pane 4): presses are counted per
 * UTC day, PRESSES_PER_DAY at most, so a stuck model is not paid for again and again; the refusal says when the
 * count starts over (00:00 UTC) in the site's own time zone.
 */
export async function retrySuggestions({ q, one, chain, done, pool, env }, ws, loc, keyword, fresh) {
  if (Number(fresh.presses_today) >= PRESSES_PER_DAY) {
    const reset = await one(`select to_char((date_trunc('day', now() at time zone 'utc') + interval '1 day') at time zone 'utc'
                                      at time zone report_timezone, 'HH24:MI') as at from workspaces where id = $1`, [ws]);
    return { _status: 409, error: 'retries_used', reason: `We couldn't write suggestions for this one today; try again after ${reset?.at ?? '00:00'} your time.` };
  }
  // CVL-739: a brief whose suggestions failed holds no place this month (0377); written again it does, when it was made
  // this month and is not the owner-paid rebuild (countedThisMonth, 0516's rule, on the database's clock). One already
  // holding its place (a paid build being made) takes no other; a free one being made (#1805 r2) holds none either way,
  // and the press carries `free`, so it never takes a free build over as paid. Only a press that takes a place: the gate
  // and the pending mark that holds the place are one transaction under the account's allowance lock, taken before the
  // row as make-brief's claim takes them (CVL-537): at the last place one press writes, the other is refused with the
  // allowance sentence and buys nothing.
  const over = await inTransaction(pool, q, async (tq) => {
    await lockAllowance(tq, ws, 'page_plans');
    const [row] = await tq(`select status, suggestions_status, free_build, generated_at, now() as db_now from seo_briefs where id = $1 for update`, [fresh.id]);
    const at = row ? new Date(row.db_now) : new Date();
    if (row && !countedThisMonth(row, at) && countedThisMonth({ ...row, suggestions_status: 'pending' }, at)) {
      const refusal = await allowanceRefusal(async (sql, p) => (await tq(sql, p))[0] ?? null, ws, 'page_plans', 1, env);
      if (refusal) return refusal;
    }
    await tq(`update seo_briefs set suggestions_status = 'pending', updated_at = now(),
                     suggestions = coalesce(suggestions, '{}'::jsonb)
                       || jsonb_build_object('pressDay', to_char(now() at time zone 'utc', 'YYYY-MM-DD'), 'presses', $2::int + 1)
               where id = $1 and suggestions_status = 'failed'`, [fresh.id, Number(fresh.presses_today)]);
    return null;
  });
  if (over) return over;
  let status;
  try {
    // CVL-626 (#1805 r2): Try again on the free rebuild stays free (the lease moves a free build only for a free caller).
    // CVL-739: and it never starts the brief over, even when a newer crawl would (the suggestions pass only).
    status = await chain.briefs.advance(ws, loc, keyword, { free: fresh.free_build === true, suggestionsOnly: true });
  } catch (error) {
    if (error?.cap) return { _status: 402, error: 'cap', reason: error.message };
    throw error;
  }
  return done(ws, { briefId: fresh.id, status });
}
