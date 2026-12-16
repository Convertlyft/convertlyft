/**
 * CHANGE READINGS (CVL-846 S23; owner 7 Nov row 1, "D10 lifted for marked changes"; Orchestrator's rulings 12 Nov).
 *
 * One reading per fix claim ("I fixed it") or marked change, of ONE figure picked when it was marked: a to-do's own
 * finding names it (insights.predicted_metric, `signalKey[:subject]`, and predicted_direction). A marked change has
 * no figure until a door picks one, so its reading waits unread.
 *
 * The one reading rule (SYSTEM 5.4):
 *   - 7 complete report days on each side, the change day left out;
 *   - insight/math.ts diffVerdict through todos-worked.ts workedVerdict, in the figure's good direction: 100 on each
 *     side and 5 expected, then the 95% band of after minus before;
 *   - a side short of that widens both windows by 7 days at a time, up to 28.
 * The words: Better · Worse · Too early (a count of complete days, never a date) · Not judged (a reason).
 * Binary-evidence mode (CVL-99): "No clear change" needs an equivalence margin nobody has set, so it is never written;
 * a band that still crosses 0 at 28 days is Not judged. No confidence numbers. Every sentence ends with CAVEAT.
 * A reading turns final, and is copied once into loop_verdicts, when no day of its after window can still be
 * recounted (the last RECOUNT_DAYS complete days, as funnel-daily recounts them).
 */
import type { PgDriver } from '../driver';
import type { SignalSet } from '../insight/types';
import { baseOf, type RawWindow } from '../insight/signals';
import { workedVerdict } from '../todos-worked';

export const READ_DAYS = 7;
export const MAX_DAYS = 28;
/** ponytail: funnel-daily-cron.ts RECOUNT_DAYS; one constant per job until a third needs it. */
export const RECOUNT_DAYS = 3;
export const CAVEAT = "It can't show your change caused it.";

export interface Counts { r: number; v: number }
/** The figure's count over one window of whole report days, inclusive; null when that window has no base for it. */
export type CountRead = (from: string, to: string) => Promise<Counts | null>;
export type Word = 'better' | 'worse' | 'too_early' | 'not_judged';

/** The Not judged reasons. Owner wording to confirm before the prod push (PR body). */
export const NOT_JUDGED = {
  tooFew: (b: Counts, a: Counts) => `Too few to tell: ${int(b.r)} of ${int(b.v)} before and ${int(a.r)} of ${int(a.v)} after`,
  noClearMove: 'No clear move, and not enough to rule one out',
  noBase: 'The figure has nothing to count it against on one side',
};

export interface Reading {
  word: Word;
  /** The window length each side it was read on. */
  days: number;
  /** Complete days after the change, of `days`. */
  afterComplete: number;
  /** After-window days that can still be recounted. */
  mayMove: number;
  before?: Counts;
  after?: Counts;
  reason?: string;
  final: boolean;
  says: string;
}

const int = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (c: Counts) => `${((100 * c.r) / c.v).toFixed(1)}% (${int(c.r)} of ${int(c.v)})`;
export const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

function sentence(r: Omit<Reading, 'says'>): string {
  const head = r.word === 'too_early' ? `Too early: ${r.afterComplete} of ${r.days} days after are complete.`
    : r.word === 'not_judged' ? `Not judged · ${r.reason}.`
    : `${r.word === 'better' ? 'Better' : 'Worse'}: ${pct(r.before!)} before and ${pct(r.after!)} after, ${r.days} days each side.`;
  const moving = r.word !== 'too_early' && r.mayMove > 0 ? ` May still move: ${r.mayMove} of its days can still be recounted.` : '';
  return `${head}${moving} ${CAVEAT}`;
}

/** One reading as of `lastComplete`, the newest complete report day. */
export async function readOne(x: { changeDay: string; lastComplete: string; direction: 'up' | 'down'; count: CountRead }): Promise<Reading> {
  const done = (r: Omit<Reading, 'says' | 'final' | 'mayMove'>): Reading => {
    const mayMove = r.word === 'too_early' ? 0
      : Math.min(r.days, Math.max(0, dayDiff(shiftDay(x.changeDay, r.days), shiftDay(x.lastComplete, -RECOUNT_DAYS))));
    const out = { ...r, mayMove, final: r.word !== 'too_early' && mayMove === 0 };
    return { ...out, says: sentence(out) };
  };
  const afterAll = Math.max(0, dayDiff(x.lastComplete, x.changeDay));
  for (let days = READ_DAYS; ; days += READ_DAYS) {
    const afterComplete = Math.min(days, afterAll);
    if (afterComplete < days) return done({ word: 'too_early', days, afterComplete });
    const before = await x.count(shiftDay(x.changeDay, -days), shiftDay(x.changeDay, -1));
    const after = await x.count(shiftDay(x.changeDay, 1), shiftDay(x.changeDay, days));
    if (!before || !after) return done({ word: 'not_judged', days, afterComplete, reason: NOT_JUDGED.noBase });
    const v = workedVerdict({ r0: before.r, v0: before.v, r1: after.r, v1: after.v, direction: x.direction });
    if (v.state === 'worked' || v.state === 'worse') return done({ word: v.state === 'worked' ? 'better' : 'worse', days, afterComplete, before, after });
    if (days >= MAX_DAYS) {
      const reason = v.state === 'too_few' ? NOT_JUDGED.tooFew(before, after) : NOT_JUDGED.noClearMove;
      return done({ word: 'not_judged', days, afterComplete, before, after, reason });
    }
  }
}

/**
 * The figure out of one window. A signal row: its count over its denominator. No row: 0 over the base it would have
 * had (insight/signals.ts baseOf: a fixed dead-click page is 0 of its page views). Null when there is no base: no
 * denominator at all, or a bare count that is not two proportions.
 */
export function readCounts(raw: RawWindow, set: SignalSet, metric: string): Counts | null {
  if (metric === 'conversions') return set.sessions > 0 ? { r: set.conversions, v: set.sessions } : null;
  const i = metric.indexOf(':');
  const key = i === -1 ? metric : metric.slice(0, i);
  const subject = i === -1 ? '' : metric.slice(i + 1);
  const s = set.signals.find((x) => x.key === key && x.subject === subject);
  if (s) return s.denominator != null && s.denominator > 0 ? { r: s.n, v: s.denominator } : null;
  const base = baseOf(raw, set, key, subject);
  return base != null && base > 0 ? { r: 0, v: base } : null;
}

/** The report day `at` falls on in `zone`. */
const zoneDay = (at: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

const CLAIMED = "('fix_claimed', 'confirmed_fixed', 'came_back')";

/** Every fix claim whose finding names a figure gets its reading, copied once (a claim made again is a new one). */
const SEED_SQL = `
  insert into change_readings (workspace_id, todo_id, marked_at, metric, direction, says)
  select t.workspace_id, t.id, t.claimed_at, i.predicted_metric, i.predicted_direction, $1
    from todos t
    join insights i on i.workspace_id = t.workspace_id and 'insight:' || i.stable_key = t.problem_key
   where t.status in ${CLAIMED} and t.claimed_at is not null
     and i.predicted_metric is not null and i.predicted_direction in ('up', 'down')
  on conflict (todo_id, marked_at) do nothing`;

/** The open readings with a figure whose mark still stands: the claim is the to-do's current one. */
const DUE_SQL = `
  select r.id::text, r.workspace_id::text ws, r.marked_at, r.metric, r.direction, w.report_timezone zone
    from change_readings r
    join workspaces w on w.id = r.workspace_id
    left join todos t on t.id = r.todo_id
   where not r.final and r.metric is not null
     and (r.change_marker_id is not null or (t.claimed_at = r.marked_at and t.status in ${CLAIMED}))
   order by r.workspace_id, r.marked_at`;

export interface RunOptions {
  now: Date;
  /** The figure over one window of one site. */
  count: (ws: string, metric: string, from: string, to: string) => Promise<Counts | null>;
}

/** The nightly job's work: seed, read every open reading, copy the final ones into the ledger. Never throws per site. */
export async function runReadings(db: PgDriver, opts: RunOptions): Promise<{ seeded: number; read: number; final: number; errors: string[] }> {
  const before = (await db.query<{ n: number }>('select count(*)::int n from change_readings'))[0]!.n;
  await db.exec(SEED_SQL, [`Too early: 0 of ${READ_DAYS} days after are complete. ${CAVEAT}`]);
  const seeded = (await db.query<{ n: number }>('select count(*)::int n from change_readings'))[0]!.n - before;
  const due = await db.query<{ id: string; ws: string; marked_at: string | Date; metric: string; direction: 'up' | 'down'; zone: string | null }>(DUE_SQL);
  let read = 0;
  let final = 0;
  const errors: string[] = [];
  for (const d of due) {
    try {
      const zone = d.zone || 'UTC';
      const r = await readOne({
        changeDay: zoneDay(new Date(d.marked_at), zone),
        lastComplete: shiftDay(zoneDay(opts.now, zone), -1),
        direction: d.direction,
        count: (from, to) => opts.count(d.ws, d.metric, from, to),
      });
      await db.exec(
        `update change_readings set word = $2, reason = $3, days = $4, days_after_complete = $5, may_move = $6,
                before_n = $7, before_d = $8, after_n = $9, after_d = $10, says = $11, final = $12, read_at = $13
          where id = $1`,
        [d.id, r.word, r.reason ?? null, r.days, r.afterComplete, r.mayMove, r.before?.r ?? null, r.before?.v ?? null,
          r.after?.r ?? null, r.after?.v ?? null, r.says, r.final, opts.now.toISOString()]);
      if (r.final) {
        await db.exec(
          `insert into loop_verdicts (workspace_id, reading_id, metric, word, reason, days, before_n, before_d, after_n, after_d, says, decided_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (reading_id) do nothing`,
          [d.ws, d.id, d.metric, r.word, r.reason ?? null, r.days, r.before?.r ?? null, r.before?.v ?? null,
            r.after?.r ?? null, r.after?.v ?? null, r.says, opts.now.toISOString()]);
        final++;
      }
      read++;
    } catch (err) {
      errors.push(`${d.ws.slice(0, 8)} ${String((err as Error)?.message ?? err).slice(0, 200)}`);
    }
  }
  return { seeded, read, final, errors };
}
