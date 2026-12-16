// CVL-889 S5 — "WHO STOPPED HERE?": the visits behind a funnel step's "Did not go on", for Visits to list.
//
// The set is the funnel's own (explore-sql.mjs buildFunnelStoppedSql: its chain, in order, step 1's device, Home's
// people), so the list holds exactly the visits the step's count counted. The count itself is not read here: the page
// asks /funnel with the same steps, window and device, so the two numbers are one read.
//
// Read a report day at a time, newest first, 50 visits a page (the Visits list's page), each day its own bounded read:
// a day the database cancels for time is named in `unread` (never zero) and the next day is read; a day not started
// before `deadline` ends the page, and `next` resumes from it. `next` is "<day>" or "<day>,<started_at>,<session id>".
import { buildFunnelStoppedSql } from './explore-sql.mjs';
import { SALE_STEPS_SQL, SESSIONS_PAGE, SESSION_ID_RE, stoppedDaySql } from './sessions-sql.mjs';

/** How long a page starts new day reads (/funnel-stopped and cvl_funnel_stopped); it ends there and `next` resumes from that day. */
export const STOPPED_BUDGET_MS = 1_200;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const tooSlow = (err) => err?.code === '57014' || /statement timeout/.test(err?.message ?? '');

/** Where a page starts: the newest day, or the cursor's day (and the visit it continues after). */
function startOf(cursor, from, to) {
  if (cursor == null) return { day: to, after: [null, null] };
  const [day, at, id, extra] = String(cursor).split(',');
  const ok = DAY_RE.test(day ?? '') && day >= from && day <= to && extra === undefined
    && (at === undefined ? id === undefined : AT_RE.test(at) && SESSION_ID_RE.test(id ?? ''));
  if (!ok) throw new Error('bad cursor');
  return { day, after: at === undefined ? [null, null] : [at, id] };
}

/**
 * One page of the visits that stopped at step `at` (1-based) of `steps` over the report days from..to.
 * `run(sql, params)` answers rows. Returns { sessions, next, unread, saleSteps } (the site's sale steps, for a listed visit's
 * outcome, as /sessions gives them).
 * @param {(sql: string, params: unknown[]) => Promise<any[]>} run
 * @param {{ ws: string, from: string, to: string, steps: object[], device?: string, at: number, cursor?: string | null, deadline: number }} o
 */
export async function readStopped(run, { ws, from, to, steps, device, at, cursor = null, deadline }) {
  const { sql: ids, stepParams } = buildFunnelStoppedSql(steps, device, at);
  const sql = stoppedDaySql(ids, stepParams.length);
  let { day, after } = startOf(cursor, from, to);
  const out = { sessions: [], next: null, unread: [] };
  for (; day >= from; day = dayBefore(day), after = [null, null]) {
    if (Date.now() > deadline) {
      out.next = day;
      break;
    }
    try {
      const [{ blob }] = await run(sql, [ws, day, day, ...stepParams, ...after, SESSIONS_PAGE - out.sessions.length]);
      out.sessions.push(...blob.sessions);
      if (blob.next) {
        out.next = `${day},${blob.next}`;
        break;
      }
    } catch (err) {
      if (!tooSlow(err)) throw err;
      out.unread.push({ day, reason: 'too_slow' });
    }
    if (out.sessions.length >= SESSIONS_PAGE) {
      out.next = dayBefore(day) >= from ? dayBefore(day) : null;
      break;
    }
  }
  const [{ sale_steps: saleSteps }] = await run(SALE_STEPS_SQL, [ws]);
  return { ...out, saleSteps };
}
