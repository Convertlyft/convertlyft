/**
 * THE TO-DO ENGINE (CVL-388 S8, migration 0378). Every producer — the insight engine, the watch
 * sweep, the errors state machine — hands its run's findings to `syncTodos`, which keeps ONE row
 * per (site, problem_key) and moves it through the owner's states:
 *
 *   seen, new                         → to_do (while fewer than OPEN_CAP are open)
 *   seen, was gone                    → to_do
 *   seen, was confirmed_fixed         → came_back
 *   seen, later and its snooze passed → to_do
 *   not seen this run, was fix_claimed→ confirmed_fixed (verified_at)
 *   not seen this run, otherwise open → gone
 *   not_a_problem                     → never moved by a run: the owner's answer stands
 *
 * A run that fails calls `markSourceFailed` instead, which writes only the source's
 * last_failed_at: its to-dos stay exactly as they were (S9's "Checks delayed").
 */
import { errorWhere } from './error-name';
import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { GOOGLE_OPEN_CAP, GOOGLE_RULE_IDS, insightPlace, placeOrder, tagFor, watchPlace, type Placed } from './todo-groups';
import { exitUsual } from './insight/titles';
import { isFlagOn } from './runtime-flags';

export const OPEN_CAP = 20;
/** CVL-603 (0535): how long a free scan's "Marked fixed by you" tick waits for its to-do, applied or not. */
export const PREMARK_DAYS = 30;
/** States that count against the cap: what the owner still has to act on or wait on. */
const OPEN = ['to_do', 'came_back', 'fix_claimed'];

export type TodoSource = 'insights' | 'watch' | 'errors';
export type TodoTag = 'fix' | 'grow' | 'good';
/** `place` (todo-groups.ts): the group and whether it is technical — the list's order, before the producer's rank. */
export type TodoItem = { problemKey: string; area: string; tag?: TodoTag; title: string | null; ref: string; rank: number; place?: Placed };
type Row = { id: string; status: string; snoozed: boolean };

function nextStatus(row: Row | undefined): string {
  if (!row) return 'to_do';
  if (row.status === 'gone') return 'to_do';
  if (row.status === 'confirmed_fixed') return 'came_back';
  if (row.status === 'later' && !row.snoozed) return 'to_do';
  return row.status;
}

/** One producer's whole view of one site, from one successful run. */
/** `reserveOn`: seo_todos_google_reserve, read by the caller when it syncs inside a transaction (a flag read is its own). */
export async function syncTodos(db: PgDriver, ws: string, source: TodoSource, items: TodoItem[], reserveOn?: boolean): Promise<void> {
  const run = randomUUID();
  // One per problem, the highest rank kept; highest rank first, so the cap admits the most important.
  const byKey = new Map<string, TodoItem>();
  for (const it of items) if (!byKey.has(it.problemKey) || byKey.get(it.problemKey)!.rank < it.rank) byKey.set(it.problemKey, it);
  // The list's order admits first (CVL-388 What to do rework): group, technical last inside it, then the producer's rank.
  const order = (it: TodoItem) => (it.place ? placeOrder(it.place) : 99);
  const seen = [...byKey.values()].sort((a, b) => order(a) - order(b) || b.rank - a.rank);

  const [counted] = await db.query<{ n: number }>(
    `select count(*)::int n from todos where workspace_id = $1 and status in ('to_do', 'came_back', 'fix_claimed')`, [ws]);
  let open = counted?.n ?? 0;
  // Found on Google, a few at a time (owner: ~3): the rest wait, offered again by the next run. Counted over this run's
  // own items that are already open — one this run no longer sees is about to go, and frees its place now.
  // CVL-444 S2 (seo_todos_google_reserve, default OFF): the places Found on Google is waiting for are held for it,
  // and (owner 10-22) a technical Found on Google item is a Google item everywhere: it may take a held place and it
  // counts toward GOOGLE_OPEN_CAP. With the flag off, only non-technical ones count, as before.
  reserveOn ??= await isFlagOn(db, 'seo_todos_google_reserve');
  const isGoogle = (it: TodoItem) => it.place?.group === 'google' && (reserveOn || !it.place.technical);
  const googleKeys = seen.filter(isGoogle).map((it) => it.problemKey);
  const [g] = await db.query<{ n: number }>(
    `select count(*)::int n from todos where workspace_id = $1 and problem_key = any($2::text[]) and status in ('to_do', 'came_back', 'fix_claimed')`,
    [ws, googleKeys]);
  let google = g?.n ?? 0;
  let reserve = reserveOn ? await googleReserve(db, ws, source, seen) : 0;
  // CVL-603 (0535): the free scan's ticks, carried in at claim. Expired ones go first, every site's, applied or not.
  await db.exec('delete from todo_premarks where created_at < now() - make_interval(days => $1::int)', [PREMARK_DAYS]);
  const ticked = new Set((await db.query<{ problem_key: string }>(
    'select problem_key from todo_premarks where workspace_id = $1', [ws])).map((r) => r.problem_key));
  // IR-1: a to-do stored under a key's former form keeps its row (id, first seen, the owner's mark) under the new key.
  for (const it of seen) {
    for (const old of formerKeys(it.problemKey)) {
      await db.exec(
        `update todos set problem_key = $3 where workspace_id = $1 and problem_key = $2
           and not exists (select 1 from todos x where x.workspace_id = $1 and x.problem_key = $3)`, [ws, old, it.problemKey]);
    }
  }
  // ponytail: one round trip per item; producers hand over tens, batch it if one ever hands thousands.
  for (const it of seen) {
    const [row] = await db.query<Row>(
      `select id, status, coalesce(snooze_until > now(), false) snoozed from todos where workspace_id = $1 and problem_key = $2`,
      [ws, it.problemKey]);
    let next = nextStatus(row);
    // A ticked to-do enters as the owner's claim; only a run that no longer finds it confirms it. Only one not on the
    // list yet: a row already there keeps its state, whatever it is (review of #1891).
    if (ticked.has(it.problemKey) && !row) next = 'fix_claimed';
    const entering = OPEN.includes(next) && !(row && OPEN.includes(row.status));
    // Over the cap it waits: not written, so it is offered again by the next run.
    const googleItem = isGoogle(it);
    if (entering && open >= OPEN_CAP - (googleItem ? 0 : reserve)) continue;
    if (entering && googleItem && google >= GOOGLE_OPEN_CAP) continue;
    if (entering) open += 1;
    if (entering && googleItem) google += 1;
    if (entering && googleItem && reserve > 0) reserve -= 1;
    const [todo] = await db.query<{ id: string }>(
      `insert into todos (workspace_id, problem_key, area, tag, title, rank, status, last_seen_at, last_checked_at, grp, technical, place, claimed_at)
       values ($1, $2, $3, $7, $4, $5, $6, now(), now(), $8, $9, $10, case when $6 = 'fix_claimed' then now() end)
       on conflict (workspace_id, problem_key) do update set
         claimed_at = case when excluded.status = 'fix_claimed' and todos.status <> 'fix_claimed' then now() else todos.claimed_at end,
         area = excluded.area, tag = excluded.tag, title = excluded.title, rank = excluded.rank,
         grp = excluded.grp, technical = excluded.technical, place = excluded.place,
         status = excluded.status, last_seen_at = now(), last_checked_at = now(),
         snooze_until = case when excluded.status = 'later' then todos.snooze_until end,
         status_changed_at = case when todos.status <> excluded.status then now() else todos.status_changed_at end
       returning id`,
      [ws, it.problemKey, it.area, it.title, it.rank, next, tagFor(it.place, it.tag ?? 'fix'), it.place?.group ?? null, it.place?.technical ?? false, order(it)]);
    await db.exec(
      `insert into todo_sources (todo_id, engine, ref, run_id, last_seen_at) values ($1, $2, $3, $4, now())
       on conflict (todo_id, engine) do update set ref = excluded.ref, run_id = excluded.run_id, last_seen_at = now()`,
      [todo!.id, source, it.ref, run]);
    if (ticked.has(it.problemKey)) await db.exec('delete from todo_premarks where workspace_id = $1 and problem_key = $2', [ws, it.problemKey]);
  }

  // What this source saw before and did not see now.
  await db.exec(
    `update todos t set
       status = case when t.status = 'fix_claimed' then 'confirmed_fixed' else 'gone' end,
       verified_at = case when t.status = 'fix_claimed' then now() else t.verified_at end,
       status_changed_at = now(), last_checked_at = now()
       from todo_sources s
      where s.todo_id = t.id and s.engine = $2 and s.run_id <> $3
        and t.workspace_id = $1 and t.status in ('to_do', 'later', 'came_back', 'fix_claimed')`,
    [ws, source, run]);
  await db.exec(
    `insert into todo_source_checks (workspace_id, source, last_ok_at, last_run_id) values ($1, $2, now(), $3)
     on conflict (workspace_id, source) do update set last_ok_at = now(), last_run_id = excluded.last_run_id`,
    [ws, source, run]);
}

/**
 * CVL-444 S2: how many of the cap's places to hold for Found on Google — the engine's open findings placed
 * there that have no open to-do yet, at most GOOGLE_OPEN_CAP less those already open. Every producer holds
 * them (the watch sweep runs every 5 minutes and would otherwise fill the places before the weekly run):
 * [removed when published: a note that named a real site or a private business detail]
 */
async function googleReserve(db: PgDriver, ws: string, source: TodoSource, seen: TodoItem[]): Promise<number> {
  // Another producer (the 5-minute watch sweep) reads only the findings that can be Found on Google, never every one.
  const insights = source === 'insights' ? seen : await insightTodoItems(db, ws, GOOGLE_RULE_IDS);
  const keys = insights.filter((it) => it.place?.group === 'google').map((it) => it.problemKey);
  if (keys.length === 0) return 0;
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int n from todos where workspace_id = $1 and problem_key = any($2::text[]) and status in ('to_do', 'came_back', 'fix_claimed')`,
    [ws, keys]);
  const already = r?.n ?? 0;
  return Math.max(0, Math.min(GOOGLE_OPEN_CAP - already, keys.length - already));
}

/** A producer's run failed for this site: say so, and change nothing else. */
export async function markSourceFailed(db: PgDriver, ws: string, source: TodoSource): Promise<void> {
  await db.exec(
    `insert into todo_source_checks (workspace_id, source, last_failed_at) values ($1, $2, now())
     on conflict (workspace_id, source) do update set last_failed_at = now()`,
    [ws, source]);
}

/**
 * Findings that are not to-dos (CVL-388 What to do rework): the site's own errors are ONE to-do (errorTodoItems), so
 * the findings and watch trips that say the same bug again are not; and cro.cold-cta was retired (owner 2026-10-19),
 * whose findings stay open with nothing left to close them. The post-deploy re-render moves any still on the list to
 * gone (todo-rerender.ts), and the producers never hand them over again.
 */
/** IR-1: the forms a to-do's key had before (paths.exit-spike keyed a page under the bar `…:usual` until 10-20). */
export const formerKeys = (key: string): string[] => (key.startsWith('insight:paths:exit:/') ? [`${key}:usual`] : []);

export const NOT_TODO_RULES: readonly string[] = ['errors.site-code', 'sessions.crashed', 'cro.cold-cta'];
export const NOT_TODO_WATCH: readonly string[] = ['new_error_group'];

/** The insight engine's open findings (0110): ranked by its own score. */
export async function insightTodoItems(db: PgDriver, ws: string, onlyRules: readonly string[] | null = null): Promise<TodoItem[]> {
  const rows = await db.query<TodoItem & { ruleId: string; severity: string; pages: string | null; evidence: Array<{ name: string; value: unknown }> | null }>(
    `select 'insight:' || stable_key "problemKey", surface area, rule_id "ruleId", severity, evidence,
            (select e->>'value' from jsonb_array_elements(coalesce(evidence, '[]'::jsonb)) e where e->>'name' = 'Pages' limit 1) pages,
            case severity when 'win' then 'good' when 'info' then 'grow' else 'fix' end tag, title, stable_key ref,
            -- Broken first (the list's order), then the engine's own score.
            (score + case when severity = 'broken' then 1000 else 0 end)::float8 rank
       from insights where workspace_id = $1 and status in ('open', 'regressed')
        and gate_shown is not false -- CVL-388 S11: under 30 visits and 5 results is held back
        and rule_id <> all($2::text[]) -- NOT_TODO_RULES
        and ($3::text[] is null or rule_id = any($3::text[])) -- CVL-444 S2: one producer's subset`, [ws, NOT_TODO_RULES, onlyRules]);
  return rows.map(({ ruleId, severity, pages, evidence, ...it }) => ({
    ...it,
    place: insightPlace({ ruleId, stableKey: it.ref, severity, pages: pages ? pages.split(' · ') : [], usual: exitUsual(it.ref, evidence ?? []) }),
  }));
}

/** The watch sweep's trips still firing that nobody dismissed (watch-store openTrips' rows). */
export async function watchTodoItems(db: PgDriver, ws: string): Promise<TodoItem[]> {
  const rows = await db.query<TodoItem & { kind: string }>(
    `select 'watch:' || regexp_replace(trip_key, '^[^:]+:', '') "problemKey", 'urgent' area, what title,
            trip_key ref, (100 - severity)::float8 rank, kind
       from watch_trips where workspace_id = $1 and cleared_at is null and dismissed_at is null
        and kind <> all($2::text[]) -- NOT_TODO_WATCH`, [ws, NOT_TODO_WATCH]);
  return rows.map(({ kind, ...it }) => ({ ...it, place: watchPlace(kind) }));
}

/** The one error to-do's key (CVL-388 What to do rework): every error of the site's own, as one to-do. */
export const ERRORS_KEY = 'errors:site';
export const ERRORS_MIN_TIMES = 10;

/**
 * Errors that are the site's own code and need it now — new, escalating or back again (0174) — as ONE to-do per site
 * (owner 2026-10-19: one bug never shows as three or four to-dos). It links to Errors, and its detail names the top
 * three (todos-read.ts). Ranked as a broken finding, never by raw event count, so it cannot push the rest off the list.
 */
export async function errorTodoItems(db: PgDriver, ws: string): Promise<TodoItem[]> {
  const [facts] = await db.query<{ errors: number; times: number }>(
    `select count(*)::int errors, coalesce(sum(event_count), 0)::float8 times
       from issue_groups where workspace_id = $1 and owner = 'yours' and status in ('new', 'escalating', 'regressed')`, [ws]);
  // Owner 2026-10-19: a to-do only once they recur — at least ERRORS_MIN_TIMES; fewer stay in Errors, off the list.
  if (!facts?.errors || facts.times < ERRORS_MIN_TIMES) return [];
  return [{ problemKey: ERRORS_KEY, area: 'errors', title: errorsTitle(facts.errors, facts.times), ref: ERRORS_KEY, rank: 1000, place: { group: 'broken', technical: false } }];
}

/** The error to-do's title from its stored facts (the post-deploy re-render uses this too). */
export function errorsTitle(errors: number, times: number): string {
  const n = Math.round(times);
  return `Your site's code is failing (${errors === 1 ? '1 error' : `${errors.toLocaleString('en-US')} errors`}, ${n === 1 ? 'once' : `${n.toLocaleString('en-US')} times`})`;
}

// S9-4: an error to-do's title in plain words (the raw message is evidence only, in the to-do's detail).
const ERROR_TITLE = {
  exception: { new: 'A new script error on your site', escalating: 'A script error on your site is happening more often', regressed: 'A script error on your site is back' },
  resource: { new: 'A file your site needs fails to load', escalating: 'A file your site needs fails to load more often', regressed: 'A file your site needs failed to load again' },
  request: { new: 'A new failed request from your site', escalating: 'A request from your site fails more often', regressed: 'A failed request from your site is back' },
} as const;
export function errorTitle(kind: string, status: string, count: number, culprit: string | null = null): string {
  const byStatus: Record<string, string> = ERROR_TITLE[kind as keyof typeof ERROR_TITLE] ?? ERROR_TITLE.exception;
  const what = byStatus[status] ?? ERROR_TITLE.exception.new;
  // QA-046: two errors of one kind read alike, so where it happens names it — a file or function, whole or not at all.
  const where = errorWhere(culprit);
  return `${where ? what.replace(' on your site', '').replace(' from your site', '') + ` (in ${where})` : what} — ${count === 1 ? 'once so far' : `${count.toLocaleString('en-US')} times`}`;
}

const ITEMS: Record<TodoSource, (db: PgDriver, ws: string) => Promise<TodoItem[]>> = {
  insights: insightTodoItems,
  watch: watchTodoItems,
  errors: errorTodoItems,
};

/**
 * Called by a producer after its pass over one site: a whole pass syncs that source's to-dos, a
 * failed or partial one only marks it stale. Never throws: the to-dos must not cost the producer
 * its run (a failure here is itself recorded as the source being stale).
 *
 * CVL-444 S4 review: one sync of a site's source at a time, for every source and with every flag (Monday's run and a
 * crawl day's after-crawl check both sync 'insights'; interleaved, each one's "no longer seen" step marked the other's
 * fresh rows gone). The read and the sync are one transaction under a per-site, per-source lock, so a sync that fails
 * part-way changes nothing (it is marked stale, as before) rather than leaving half its rows written.
 */
export async function afterProducer(db: PgDriver, ws: string, source: TodoSource, whole: boolean): Promise<void> {
  try {
    const reserveOn = whole ? await isFlagOn(db, 'seo_todos_google_reserve') : false;
    if (whole) await db.transaction(async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`todos:${ws}:${source}`]);
      await syncTodos(tx, ws, source, await ITEMS[source](tx, ws), reserveOn);
    });
    else await markSourceFailed(db, ws, source);
  } catch (err) {
    console.error(`todos: ${source} on ${ws}: ${(err as Error).message}`);
    await markSourceFailed(db, ws, source).catch(() => {});
  }
}
