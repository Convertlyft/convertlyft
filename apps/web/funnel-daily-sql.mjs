import { createHash } from 'node:crypto';
import { buildFunnelSql } from './explore-sql.mjs';

// CVL-388 S17 — FUNNELS COUNTED ONCE A DAY (funnel_daily, 0390; written by scripts/funnel-daily-cron.ts).
//
// A funnel counts visits, each on the day it started (explore-sql.mjs buildFunnelSql), so a day's counts
// add up exactly. Every saved funnel is stored per closed day of the site's report zone, keyed by WHAT is
// counted (`stepsKey`, the steps as the compiler reads them) rather than by a funnel id: any door that
// holds the steps — the Funnels page, cvl_funnel_report, a funnel being edited back to a stored shape —
// reads the same rows, and a changed step is simply another key.
//
// A window is read from the table only when EVERY closed day in it is stored; today is counted live (one
// day, the size guard still applies). Anything else — a day not built yet, a device split, a funnel that
// is not saved — returns null and the caller counts live as before. Medians cannot be added up across
// days, so a stored read has none (null), and says `stored: true`.

const canon = (s) => ({
  event: s.event,
  path: s.path || null,
  method: s.method || null,
  page_type: s.page_type || null,
  or: Array.isArray(s.or) && s.or.length ? [...s.or].sort() : null,
  // CVL-821: only a section step carries its match, so every other funnel keeps the key its stored days have.
  ...(s.match === 'section' ? { match: 'section' } : {}),
});

/** What is counted, as a short stable key: the steps in the compiler's shape (funnel-main compilerSteps). */
export function stepsKey(steps) {
  return createHash('sha256').update(JSON.stringify(steps.map(canon))).digest('hex').slice(0, 32);
}

/** $1 ws, $2 steps key, $3..$4 the closed days wanted. Never reads events_v2. */
export const FUNNEL_DAILY_READ_SQL = `
select day::text, counts, converted_end from funnel_daily
 where workspace_id = $1 and steps_key = $2 and day between $3::date and $4::date`;

const DAY_MS = 86_400_000;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS) + 1;

/** The night run's start (scripts/railway-fleet.mjs funnel-daily, '0 3 * * *') and how far back it stores (its DAYS). */
export const FUNNEL_NIGHT_UTC_HOUR = 3;
export const FUNNEL_STORED_DAYS = 90;

/**
 * CVL-769 (owner 3 Nov): a window refused as too big whose days the night run stores, and when that run next starts,
 * as the page says it: { day: 'today' | 'tomorrow', time: 'HH:MM' } in the site's zone. Never a minute it finishes
 * (it stops at 04:00 UTC; a day can time out). Null where stored days never answer: a device split, a day older than
 * the stored days, only today. A run already started counts as passed: the next is tomorrow's.
 * @param {{ from: string, to: string, today: string, device?: string | null, now: number, zone: string }} q
 */
export function nightCount({ from, to, today, device = null, now, zone }) {
  if (device != null && device !== 'all') return null;
  const closedTo = to < today ? to : addDays(today, -1);
  if (from > closedTo || from < addDays(today, -FUNNEL_STORED_DAYS)) return null;
  const n = new Date(now);
  const next = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + (n.getUTCHours() < FUNNEL_NIGHT_UTC_HOUR ? 0 : 1), FUNNEL_NIGHT_UTC_HOUR);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(next) === today ? 'today' : 'tomorrow';
  return { day, time: new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(next) };
}

/**
 * The window from the stored days plus today's live count, or null to count live.
 * @param {(sql: string, params: unknown[]) => Promise<any[]>} run  one statement → rows (report zone already applied by the caller's driver)
 * @param {{ ws: string, steps: object[], from: string, to: string, today: string, device?: string | null }} q
 */
export async function readStoredFunnel(run, { ws, steps, from, to, today, device = null }) {
  if (device != null && device !== 'all') return null;
  const closedTo = to < today ? to : addDays(today, -1);
  if (from > closedTo) return null;
  const rows = await run(FUNNEL_DAILY_READ_SQL, [ws, stepsKey(steps), from, closedTo]);
  if (rows.length !== daysBetween(from, closedTo)) return null;
  const counts = steps.map(() => 0);
  let convertedEnd = 0;
  for (const r of rows) {
    r.counts.forEach((n, i) => { counts[i] += Number(n); });
    convertedEnd += Number(r.converted_end);
  }
  if (to >= today) {
    const { sql, stepParams } = buildFunnelSql(steps);
    const [tail] = await run(sql, [ws, today, today, ...stepParams]);
    tail.blob.steps.forEach((n, i) => { counts[i] += Number(n); });
    convertedEnd += Number(tail.blob.convertedEnd ?? 0);
  }
  return { steps: counts, medianSeconds: steps.map(() => null), convertedEnd, stored: true };
}

// CVL-388 Funnels left list: each row's rate and trend, read only from the stored days.
/** The full days a row covers, ending yesterday in the site's zone. */
export const RECENT_DAYS = 14;

const shiftDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * { from, to }: the closed days a row may read, RECENT_DAYS + 1 of them before `today` (YYYY-MM-DD in the site's
 * zone). One more than a row needs: funnel-daily runs at 03:00 UTC, which west of UTC−3 is still the evening
 * before, so for most of the day yesterday is not built yet and the row ends the day before (Pane 4, #1103).
 */
export function recentWindow(today) {
  return { from: shiftDay(today, -(RECENT_DAYS + 1)), to: shiftDay(today, -1) };
}

/** $1 ws, $2 steps keys, $3..$4 the days: every stored day of these funnels in the window. Never reads events_v2. */
export const FUNNEL_RECENT_SQL = `
select steps_key, day::text, counts from funnel_daily
 where workspace_id = $1 and steps_key = any($2::text[]) and day between $3::date and $4::date`;

/**
 * One funnel's row over up to RECENT_DAYS days ending at its NEWEST stored day in `win` (Orchestrator: whatever
 * the zone and the cron's clock): finished over started, how many days that is (the row says "14 days to Oct 18"),
 * and each day's rate for the trend (null on a day nobody started, never 0%). Null only when no day is stored.
 * @param {Array<{ day: string, counts: number[] }>} days @param {{ from: string, to: string }} win
 */
export function recentFromDays(days, win) {
  const stored = days.filter((d) => d.day >= win.from && d.day <= win.to).sort((a, b) => (a.day < b.day ? -1 : 1));
  if (stored.length === 0) return null;
  const to = stored.at(-1).day;
  const from = shiftDay(to, -(RECENT_DAYS - 1));
  const inWin = stored.filter((d) => d.day >= from);
  const first = (d) => Number(d.counts[0] ?? 0);
  const last = (d) => Number(d.counts[d.counts.length - 1] ?? 0);
  const started = inWin.reduce((s, d) => s + first(d), 0);
  const finished = inWin.reduce((s, d) => s + last(d), 0);
  return {
    from: inWin[0].day,
    to,
    days: inWin.length,
    started,
    finished,
    rate: started > 0 ? finished / started : null,
    trend: inWin.map((d) => ({ day: d.day, rate: first(d) > 0 ? last(d) / first(d) : null })),
  };
}
