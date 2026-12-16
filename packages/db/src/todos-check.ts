/**
 * HOW WE'LL CHECK, AS A RECORD (CVL-388 S13a). Every to-do is looked at again by the producer that found
 * it (todos.ts): the watch sweep and the errors state machine every five minutes, the insight engine every
 * Monday at 07:00 UTC (and a crawl finding only changes once a new crawl was read). This says, for one
 * to-do, which check that is, when it last ran on the site, what that run saw, when it runs next, and
 * whether it is late — the facts behind "Confirmed fixed" and "Came back", which only a run sets.
 */
import type { TodoSource } from './todos';
import { WORKED_DAYS, type Worked } from './todos-worked';

export type CheckMethod = 'live' | 'weekly' | 'crawl';

export interface TodoCheck {
  method: CheckMethod;
  source: TodoSource;
  /** The source's last good run on this site (todo_source_checks.last_ok_at). */
  last_run_at: string | null;
  /** Set only when the source's last run failed after its last good one ("Checks delayed"). */
  last_failed_at: string | null;
  delayed: boolean;
  /** What the last good run saw: the problem still there, or not found. Null before any run. */
  found: 'still_there' | 'not_seen' | null;
  /** When the next run is due; null for a live check (minutes) and a crawl one (when a crawl is read). */
  next_run_at: string | null;
  confirmed_fixed_at: string | null;
  came_back_at: string | null;
  /** CVL-388 S13b: a confirmed fix's number, 28 days after against before (todos-worked.ts); null when not read. */
  worked: Worked | null;
  /** When Worked is first read: 28 days after Confirmed fixed, at the weekly run. Null once read, or with no number. */
  worked_from: string | null;
}

/** insight-weekly's schedule (packages/db/src/job-registry.mjs): Mondays 07:00 UTC. */
const WEEKLY_DAY = 1;
const WEEKLY_HOUR_UTC = 7;
/**
 * CVL-921 S7 (owner ruling 15 Nov): the weekly check is overdue when its last run is older than this many days (a week,
 * and a day for a Monday run that came late), or when it never ran on a site whose visits go back further. What to do
 * says "Checks delayed" (todos-read.ts) and a busy site pages (ops-alerts-checks.ts weekly_check_stale).
 */
export const WEEKLY_OVERDUE_DAYS = 8;

/** The producer that checks a to-do again; null for one nobody re-checks (an own to-do, board:). */
const sourceOf = (key: string): TodoSource | null =>
  key.startsWith('watch:') ? 'watch' : key.startsWith('error:') || key === 'errors:site' ? 'errors' : key.startsWith('insight:') ? 'insights' : null;

function nextWeekly(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), WEEKLY_HOUR_UTC));
  let add = (WEEKLY_DAY - d.getUTCDay() + 7) % 7;
  if (add === 0 && now.getTime() >= d.getTime()) add = 7;
  return new Date(d.getTime() + add * 86_400_000).toISOString();
}

const iso = (v: unknown): string | null => (v == null ? null : new Date(String(v)).toISOString());

export function checkRecord(
  todo: {
    problem_key: string; status: string; last_seen_at: string | null; last_checked_at: string | null;
    verified_at: string | null; status_changed_at: string; finding?: { rule_id?: string; measured?: boolean } | null;
    worked?: Worked | null;
  },
  checks: Array<{ source: string; last_ok_at: string | null; last_failed_at: string | null; last_run_id?: string | null }>,
  now: Date = new Date(),
  /** The runs that last saw this to-do, per source (todo_sources.run_id). */
  seenBy: Array<{ engine: string; run_id: string }> = [],
): TodoCheck | null {
  const source = sourceOf(String(todo.problem_key));
  if (source === null) return null;
  const method: CheckMethod = source !== 'insights' ? 'live' : todo.finding?.rule_id?.startsWith('seo.crawl') ? 'crawl' : 'weekly';
  const run = checks.find((c) => c.source === source);
  const lastOk = iso(run?.last_ok_at);
  const failed = iso(run?.last_failed_at);
  const delayed = failed !== null && (lastOk === null || failed > lastOk); // as the S9 banner (todos-read.ts): after the last good run
  // The last run found it exactly when the run that last saw it IS the source's last run (0393). Before
  // 0393 named runs: a run that sees a to-do stamps last_seen_at and last_checked_at together, and one that
  // does not moves only last_checked_at, so the two being equal says the same (to the clock's resolution).
  const lastRun = run?.last_run_id ?? null;
  const seenRun = seenBy.find((s) => s.engine === source)?.run_id ?? null;
  const seen = iso(todo.last_seen_at);
  const checked = iso(todo.last_checked_at);
  // A crawl finding is read again only when a new crawl is read, never by the weekly run: say nothing about it.
  const found = lastOk === null || method === 'crawl' ? null
    : lastRun !== null ? (seenRun === lastRun ? 'still_there' : 'not_seen')
      : checked === null ? null : seen !== null && seen >= checked ? 'still_there' : 'not_seen';
  const fixed = todo.status === 'confirmed_fixed';
  return {
    method,
    source,
    last_run_at: lastOk,
    last_failed_at: delayed ? failed : null,
    delayed,
    found,
    next_run_at: method === 'weekly' ? nextWeekly(now) : null,
    confirmed_fixed_at: todo.status === 'confirmed_fixed' ? iso(todo.verified_at) : null,
    came_back_at: todo.status === 'came_back' ? iso(todo.status_changed_at) : null,
    worked: fixed ? todo.worked ?? null : null,
    // Only a finding that names its number has one to read; the first weekly run 28 days after the fix reads it.
    worked_from: fixed && !todo.worked && todo.finding?.measured && todo.verified_at
      ? nextWeekly(new Date(Date.parse(todo.verified_at) + WORKED_DAYS * 86_400_000 - 1)) : null,
  };
}
