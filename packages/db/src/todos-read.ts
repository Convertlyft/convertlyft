/**
 * WHAT TO DO, READ AND MARKED (CVL-388 S9). The room, the MCP door (cvl_todos_list, cvl_todo_detail,
 * cvl_todo_mark) and REST all read and write through here, so every surface sees the same to-dos.
 *
 * Tabs: To do (open fixes and grows) · Good news · Fixed (Fixed — checking, Confirmed fixed) ·
 * Hidden (Later, Not a problem). A gone to-do shows nowhere. An owner's mark moves a to-do only
 * between the owner's own states; Confirmed fixed and Came back are the engine's (todos.ts).
 */
import type { Worked } from './todos-worked';
import { markInsight, type MarkDriver } from './insight/mark';
import { clickedOf, doFor } from './todo-do';
import type { Prediction } from './insight/check-line';
import { RESULTS, type ResultWords } from './owner-words';
import { cropTargetOf, sampleElement } from './element-crop';
import { GOOGLE_OPEN_CAP } from './todo-groups';
import type { PgDriver as ErrorDriver } from './driver';
import { markErrorFixed } from './error-triage';
import { WEEKLY_OVERDUE_DAYS, checkRecord } from './todos-check';
const wordsFor = (type: string | null): ResultWords => (RESULTS as Record<string, ResultWords>)[type ?? ''] ?? RESULTS.unknown;

/** Any driver with a transaction: the pglite and pg drivers, and the connect service's store. */
type PgDriver = MarkDriver;

export const TABS = ['to_do', 'good_news', 'fixed', 'hidden'] as const;
export type TodoTab = (typeof TABS)[number];
export const MARKS = ['to_do', 'later', 'not_a_problem', 'fix_claimed'] as const;
export type TodoMark = (typeof MARKS)[number];

const OPEN = `t.status in ('to_do', 'came_back')`;
const WHERE: Record<TodoTab, string> = {
  to_do: `${OPEN} and t.tag <> 'good'`,
  good_news: `${OPEN} and t.tag = 'good'`,
  fixed: `t.status in ('fix_claimed', 'confirmed_fixed')`,
  hidden: `t.status in ('later', 'not_a_problem')`,
};
/** CVL-889 S9: the visits a to-do's finding touched (insight/visits-affected.ts, stored as at_stake.visits); null when not
 *  counted: no finding, one stored before S9, or a problem that is not a set of visits. */
const VISITS_AFFECTED = `(select case when jsonb_typeof(i.at_stake->'visits') = 'number' then (i.at_stake->>'visits')::numeric end
  from insights i where i.workspace_id = t.workspace_id and 'insight:' || i.stable_key = t.problem_key)`;
// CVL-388 What to do rework: the group first (todo-groups.ts placeOrder, stored as todos.place); CVL-889 S9 (Orchestrator
// 12 Nov): then the visits affected, a to-do with none last in its group; then the producer's rank.
const ORDER: Record<TodoTab, string> = {
  to_do: `t.place, ${VISITS_AFFECTED} desc nulls last, t.rank desc, t.first_seen_at`, good_news: 't.rank desc, t.first_seen_at',
  fixed: 't.status_changed_at desc', hidden: 't.status_changed_at desc',
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = `t.id, t.problem_key, t.area, t.tag, t.grp "group", t.technical, t.title, t.status, t.rank::float8 rank, t.snooze_until, t.claimed_at,
  t.claim_note, t.verified_at, t.worked, t.first_seen_at, t.last_seen_at, t.last_checked_at, t.status_changed_at,
  (select json_build_object('rule_id', i.rule_id, 'surface', i.surface, 'subject_kind', i.subject_kind, 'subject', i.subject,
      'title', i.title, 'body', i.body, 'fix', i.fix, 'evidence', i.evidence,
      -- CVL-388 name-the-fix: the prediction the finding stores, for "How we'll check" (check-line.ts).
      'prediction', case when i.predicted_metric is null then null else json_build_object('metric', i.predicted_metric,
        'direction', i.predicted_direction, 'delta_pct', i.predicted_delta_pct::float8, 'verify_after', to_char(i.verify_after, 'YYYY-MM-DD')) end,
      -- CVL-388 S13b: the finding names a rate Worked can read again (the weekly run's Worked step): a count over a
      -- denominator.
      'measured', i.predicted_metric is not null and i.predicted_direction is not null and i.metric_value is not null
        and coalesce(i.denominator, 0) > 0,
      -- CVL-388 S11: the insight contract (0384); null for a finding stored before it.
      'contract', case when i.lever is null then null else json_build_object('lever', i.lever,
        'rate', case when i.rate is not null and i.denominator > 0 then json_build_object('value', i.rate::float8,
          'numerator', i.metric_value::float8, 'denominator', i.denominator::float8, 'what', i.metric_name) end,
        'comparison', i.comparison, 'at_stake', i.at_stake, 'early_signal', i.early_signal, 'do', i.do_text, 'playbook', i.skill_ref) end,
      -- CVL-521 (c): the days the finding measured, so a link opens on them; null without a run. They end on its run's
      -- last day and span the days its rule read (contract.ts at_stake.days: 28 for a level, this week for a change);
      -- a finding stored without them keeps its run's own week (the live check: a 28-day finding opened its run's week).
      'window', (select json_build_object('from', to_char(case when i.at_stake->>'days' ~ '^[1-9][0-9]*$'
            then r.window_to - ((i.at_stake->>'days')::int - 1) else r.window_from end, 'YYYY-MM-DD'),
          'to', to_char(r.window_to, 'YYYY-MM-DD'))
        from insight_runs r where r.id = i.run_id))
     from insights i where i.workspace_id = t.workspace_id and 'insight:' || i.stable_key = t.problem_key) finding,
  (select json_build_object('message', g.title, 'culprit', g.culprit, 'count', g.event_count, 'first_seen', g.first_seen)
     from issue_groups g where t.problem_key like 'error:%' and g.workspace_id = t.workspace_id
      and g.fingerprint = substr(t.problem_key, 7)) error,
  -- QA-125: a file that failed to load (watch:resource_broken:<url>) as its error, so "Show me" opens that error: the
  -- newest failure of that url since the alert, filed as an issue. Only that kind's rows run it (a one-time filter).
  (select e.issue_fingerprint from events_v2 e
    where t.problem_key like 'watch:resource_broken:%' and e.workspace_id = t.workspace_id and e.event_key = 'resource_error'
      and e.received_at >= t.first_seen_at - interval '1 day'
      and e.properties->>'url' = substr(t.problem_key, length('watch:resource_broken:') + 1)
      and exists (select 1 from issue_groups g where g.workspace_id = t.workspace_id and g.fingerprint = e.issue_fingerprint)
    order by e.received_at desc limit 1) resource_issue,
  -- CVL-388 What to do rework: the one error to-do names the site's top three (by times), each with where it happens.
  (select coalesce(json_agg(json_build_object('fingerprint', g.fingerprint, 'message', g.title, 'culprit', g.culprit,
      'kind', g.kind, 'status', g.status, 'count', g.event_count) order by g.event_count desc, g.fingerprint), '[]'::json)
     from (select * from issue_groups g where t.problem_key = 'errors:site' and g.workspace_id = t.workspace_id and g.owner = 'yours'
             and g.status in ('new', 'escalating', 'regressed') order by g.event_count desc, g.fingerprint limit 3) g) errors`;
// S9-1: an insight to-do's finding (insights, 0110) — what the room says and where "Show me" lands. Null for the
// other sources: their problem_key names their subject (watch:<kind>:<subject>, error:<fingerprint>).
// S9-4: an error to-do's error (issue_groups) — its raw message is evidence, never the title.

export type TodoRow = {
  id: string; problem_key: string; area: string; tag: 'fix' | 'grow' | 'good';
  /** CVL-388 What to do rework: the group (todo-groups.ts), null until its producer or the re-render placed it. */
  group: 'lost' | 'broken' | 'google' | 'setup' | 'good' | null; technical: boolean; title: string | null; status: string;
  rank: number; snooze_until: string | null; claimed_at: string | null; claim_note: string | null;
  verified_at: string | null; first_seen_at: string;
  /** CVL-388 S13b: did the confirmed fix move its number (todos-worked.ts, 0410); null until read. */
  worked: Worked | null; last_seen_at: string | null; last_checked_at: string | null;
  status_changed_at: string;
  finding: { rule_id: string; surface: string; subject_kind: string; subject: string; title: string; body: string;
    fix: string | null; evidence: Array<{ name: string; value: unknown }>; contract: TodoContract | null; measured?: boolean; prediction?: Prediction | null;
    /** CVL-521 (c): the days its run measured; null without a run. */
    window?: { from: string; to: string } | null } | null;
  error: { message: string; culprit: string | null; count: number; first_seen: string } | null;
  /** QA-125: a broken-file alert's error (issue_groups fingerprint); null on every other to-do. */
  resource_issue: string | null;
  /** The one error to-do (errors:site): its top three, by times; [] on every other to-do. */
  errors: Array<{ fingerprint: string; message: string; culprit: string | null; kind: string; status: string; count: number }>;
};

export async function listTodos(db: PgDriver, ws: string, { tab = 'to_do', area = null }: { tab?: TodoTab; area?: string | null } = {}) {
  if (!TABS.includes(tab)) throw new Error('bad_tab');
  const rows = await db.query<TodoRow>(
    `select ${COLS} from todos t where t.workspace_id = $1 and ${WHERE[tab]} and ($2::text is null or t.area = $2)
      order by ${ORDER[tab]} limit 50`, [ws, area]);
  // Found on Google, a few at a time (owner 2026-10-19): the first ones in the list's order; the rest wait their turn
  // (still open, not shown, not counted) — as todos.ts admits new ones.
  let google = 0;
  const waiting = new Set<string>();
  if (tab === 'to_do') for (const t of rows) if (t.group === 'google' && !t.technical && ++google > GOOGLE_OPEN_CAP) waiting.add(t.id);
  const todos = rows.filter((t) => !waiting.has(t.id));
  const [counts] = await db.query<Record<TodoTab, number>>(
    `select ${TABS.map((k) => `count(*) filter (where ${WHERE[k]})::int ${k}`).join(', ')}
       from todos t where t.workspace_id = $1 and ($2::text is null or t.area = $2)`, [ws, area]);
  // "Checks delayed" (S9): a producer's last run on this site failed after its last good one.
  const delayed = await db.query<{ source: string }>(
    `select source from todo_source_checks
      where workspace_id = $1 and last_failed_at is not null and (last_ok_at is null or last_failed_at > last_ok_at)
      order by source`, [ws]);
  // The To do count is what the list shows: Found on Google waiting its turn is not counted (in any tab's list).
  const [g] = await db.query<{ n: number }>(
    `select greatest(count(*) - ${GOOGLE_OPEN_CAP}, 0)::int n from todos t
      where t.workspace_id = $1 and ${WHERE.to_do} and t.grp = 'google' and not t.technical and ($2::text is null or t.area = $2)`, [ws, area]);
  const shown = { ...counts!, to_do: counts!.to_do - (g?.n ?? 0) };
  // CVL-388 S13a: each row carries its check record, so the room's panel says it without another read.
  const checks = await db.query<{ source: string; last_ok_at: string | null; last_failed_at: string | null; last_run_id: string | null }>(
    `select source, last_ok_at, last_failed_at, last_run_id from todo_source_checks where workspace_id = $1`, [ws]);
  const seen = todos.length === 0 ? [] : await db.query<{ todo_id: string; engine: string; run_id: string }>(
    `select s.todo_id, s.engine, s.run_id from todo_sources s join todos t on t.id = s.todo_id
      where t.workspace_id = $1 and s.todo_id = any($2::uuid[])`, [ws, todos.map((t) => t.id)]);
  const now = new Date();
  const withCheck = todos.map((t) => ({ ...t, check: checkRecord(t, checks, now, seen.filter((r) => r.todo_id === t.id)) }));
  // CVL-921 S7: when the weekly check last ran (insight_runs 'weekly'; a crawl-day top-up is not a review, CVL-530), and
  // whether it is overdue: over WEEKLY_OVERDUE_DAYS ago, or never on a site whose visits go back further. A run that
  // skips a site records no failure, so the banner above alone never said so.
  const [wk] = await db.query<{ at: string | null; overdue: boolean }>(
    `select r.at, case when r.at is not null then r.at < now() - interval '${WEEKLY_OVERDUE_DAYS} days'
         else exists (select 1 from sessions s where s.workspace_id = $1 and s.started_at < now() - interval '${WEEKLY_OVERDUE_DAYS} days') end overdue
       from (select max(computed_at) at from insight_runs where workspace_id = $1 and run_kind = 'weekly') r`, [ws]);
  const overdue = wk?.overdue === true;
  const sources = [...new Set([...delayed.map((d) => d.source), ...(overdue ? ['insights'] : [])])].sort();
  // IR-2 (Orchestrator 10-20): the ones waiting their turn are said, so neither people nor agents read them as dropped.
  return {
    tab, area, todos: withCheck, counts: shown, checks_delayed: sources.length > 0, delayed_sources: sources,
    last_checked_at: wk?.at ? new Date(String(wk.at)).toISOString() : null, weekly_overdue: overdue, waiting: { google: g?.n ?? 0 },
  };
}

export async function todoDetail(db: PgDriver, ws: string, id: string) {
  if (!UUID_RE.test(id)) return null;
  const [row] = await db.query<TodoRow>(`select ${COLS} from todos t where t.workspace_id = $1 and t.id = $2`, [ws, id]);
  if (!row) return null;
  // Scoped to the site through its to-do, like every dashboard read of these tables (todos-dashboard-scope test).
  const sources = await db.query<{ engine: string; ref: string; last_seen_at: string }>(
    `select s.engine, s.ref, s.last_seen_at from todo_sources s join todos t on t.id = s.todo_id
      where t.workspace_id = $1 and s.todo_id = $2 order by s.engine`, [ws, id]);
  // CVL-388 name-the-fix: an error or a live alert carries no finding, so its change and check come from here — the
  // same words on every door (the dashboard reads them too). A finding's change is its Do line and its check the
  // measurement it predicted (check-line.ts). do.check is the one sentence; check (S13a) is the record, no sentence.
  const [site] = await db.query<{ type: string | null }>(`select type from site_types where workspace_id = $1`, [ws]);
  // CVL-388 S13a: how we'll check, as a record (todos-check.ts).
  const checks = await db.query<{ source: string; last_ok_at: string | null; last_failed_at: string | null; last_run_id: string | null }>(
    `select source, last_ok_at, last_failed_at, last_run_id from todo_source_checks where workspace_id = $1`, [ws]);
  const seenBy = await db.query<{ engine: string; run_id: string }>(
    `select s.engine, s.run_id from todo_sources s join todos t on t.id = s.todo_id where t.workspace_id = $1 and s.todo_id = $2`, [ws, id]);
  // CVL-392: a rage or dead-click to-do's element (tag, id, first class, link), read here — on open — never by a room.
  const target = cropTargetOf(row);
  // A rage or dead-cta finding's element is the one it names by its clicked words; with none, one that has no words
  // (behavior.ts's 'an element'), so the Do line never names another element of the page (todo-do.ts elementDo).
  const named = row.finding?.rule_id === 'friction.rage' || row.finding?.rule_id === 'friction.dead-cta';
  const element = target ? await sampleElement(db as never, ws, named ? { ...target, label: clickedOf(row.finding) ?? 'an element' } : target) : null;
  return { ...row, sources, contract: row.finding?.contract ?? null, do: doFor({ ...row, element }, wordsFor(site?.type ?? null)), check: checkRecord(row, checks, new Date(), seenBy), element };
}

/** CVL-388 S11: the insight contract of the finding behind a to-do (0384), read with its finding. */
export type TodoContract = {
  lever: { kind: string; subject: string }; rate: { value: number; numerator: number | null; denominator: number; what: string | null } | null;
  comparison: { basis: 'site' | 'source' | 'bar' | 'previous_period'; value: number; n: number | null; label?: string } | null;
  at_stake: { count: number; unit: string; estimated: boolean; days?: number | null; what?: string; says?: string; rate_unit?: string; visits?: number | null }; early_signal: boolean; do: string | null; playbook: string | null;
};

/** The marks a to-do offers now, in the room's button order. Confirmed fixed, Came back and Gone are the checks' own. */
export function marksFor(status: string): TodoMark[] {
  if (status === 'to_do' || status === 'came_back') return ['fix_claimed', 'later', 'not_a_problem'];
  if (status === 'later' || status === 'not_a_problem' || status === 'fix_claimed') return ['to_do'];
  return [];
}

/** CVL-480 item 4: a mark this to-do does not offer now. Every door says so the same way (MCP refusal, API 409). */
export class MarkNotOffered extends Error {
  readonly code = 'mark_not_offered';
  constructor(readonly status: string, readonly allowed: TodoMark[]) {
    super('mark_not_offered');
  }
}

/** A to-do that changed under every write a mark tried (review of #1616): each door says "did not save, try again". */
export class MarkContended extends Error {
  readonly code = 'mark_contended';
  constructor() {
    super('mark_contended');
  }
}

/** Writes a mark tries before giving up on a to-do that keeps changing under it. */
const MARK_ATTEMPTS = 5;

/**
 * An owner's mark. `null` when this site has no such to-do. A mark the to-do does not offer now (marksFor) is refused
 * with MarkNotOffered, on every door alike. The answer carries the snooze end (Later) and the undo: the owner's own
 * state before (Came back reads as To do again), or null when that is the mark itself. Not a problem (and its undo) also tells
 * the finding's old home — the insight engine, the watch strip — so nothing there contradicts it.
 */
export async function markTodo(
  db: PgDriver, ws: string, id: string, mark: TodoMark,
  { snoozeDays = 7, note = null, by = 'button' }: { snoozeDays?: number; note?: string | null; by?: 'button' | 'mcp' } = {},
): Promise<{ id: string; before: string; after: string; snooze_until: string | null; undo: TodoMark | null } | null> {
  if (!MARKS.includes(mark)) throw new Error('bad_mark');
  let detail = await todoDetail(db, ws, id);
  if (!detail) return null;
  const days = Math.min(Math.max(Math.round(snoozeDays), 1), 90);
  // Written only over the state just read: a check that lands in between wins, and the mark is judged again against
  // what is there now (applied if the new state offers it too, else refused), however many times that happens — up to
  // MARK_ATTEMPTS (review of #1602: the second lost race was refused "not offered" even when the new state offered it).
  // ponytail: past the bound it fails as MarkContended (each door: "did not save, try again"), never as "not offered".
  let saved: { snooze_until: string | null } | undefined;
  for (let attempt = 0; ; attempt++) {
    const allowed = marksFor(detail.status);
    if (!allowed.includes(mark)) throw new MarkNotOffered(detail.status, allowed);
    [saved] = await db.query<{ snooze_until: string | null }>(
    `update todos set status = $3, status_changed_at = now(),
       snooze_until = case when $3 = 'later' then now() + make_interval(days => $4::int) end,
       claimed_at = case when $3 = 'fix_claimed' then now() when status = 'fix_claimed' then null else claimed_at end,
       -- Undoing "I fixed it" takes its note with it (QA-119): a note must never outlive the claim it explains.
       claim_note = case when $3 = 'fix_claimed' then $5 when status = 'fix_claimed' then null else claim_note end,
       -- CVL-461 S10: a re-check's words belong to the claim they answered; a new claim or its undo starts clean.
       verify_note = case when $3 = 'fix_claimed' or status = 'fix_claimed' then null else verify_note end
     where workspace_id = $1 and id = $2 and status = $6
     returning to_char(snooze_until at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as snooze_until`, [ws, id, mark, days, note, detail.status]);
    if (saved) break;
    const now = await todoDetail(db, ws, id);
    if (!now) return null;
    detail = now;
    // Judged first (the top of the loop refuses a state that does not offer the mark); only a state that still offers
    // it, lost to MARK_ATTEMPTS times, gives up.
    if (attempt + 1 >= MARK_ATTEMPTS && marksFor(now.status).includes(mark)) throw new MarkContended();
  }
  // CVL-388 S21: "I fixed it" on an error's to-do starts that error's fix clock too (Watching → Stayed fixed or
  // Came back), as cvl_error_fix_shipped does. The earliest report wins; one the error refuses (merged away,
  // not a problem) leaves the to-do's own mark standing.
  if (mark === 'fix_claimed') {
    for (const s of detail.sources) {
      if (s.engine === 'errors') await markErrorFixed(db as unknown as ErrorDriver, ws, s.ref, by, new Date().toISOString(), note ? { note } : {});
    }
  }
  if (mark === 'not_a_problem' || detail.status === 'not_a_problem') {
    const hidden = mark === 'not_a_problem';
    for (const s of detail.sources) {
      if (s.engine === 'insights') await markInsight(db, ws, s.ref, hidden ? 'ignored' : 'open');
      if (s.engine === 'watch') {
        await db.exec(`update watch_trips set dismissed_at = ${hidden ? 'now()' : 'null'}
                        where workspace_id = $1 and trip_key = $2 and cleared_at is null`, [ws, s.ref]);
      }
    }
  }
  const back = (MARKS as readonly string[]).includes(detail.status) ? (detail.status as TodoMark) : detail.status === 'came_back' ? 'to_do' : null;
  return { id, before: detail.status, after: mark, snooze_until: saved?.snooze_until ?? null, undo: back && back !== mark ? back : null };
}

/**
 * S9-3 (owner, 2026-10-18): a to-do of the owner's own, beside the found ones — the board's old tasks live on as
 * these (0378 carried them as board:you:*). No producer sees it, so no run calls it gone; the owner's marks move it.
 */
/** An owner's own to-do's title, at most this long (the dashboard's adds shorten to it: todoView todoTitle). */
export const TITLE_MAX = 300;

// S9-4 (#984 PRE-PASS F6): where an added to-do came from. Only one the owner typed is "Your own to-do"; one a
// screen added (its key names the screen) says which (What to do's area words: added_health, added_ask, added_desk).
// CVL-916: AI at work's cards carry a search from the ranked list, which a stranger may have typed into Google, so
// one added there must never read as a to-do the owner wrote.
const ADDED_FROM: Record<string, string> = { health: 'added_health', feed: 'added_ask', desk: 'added_desk' };

export async function addOwnTodo(
  db: PgDriver, ws: string, { title, key = null }: { title: string; key?: string | null },
): Promise<(TodoRow & { existed: boolean }) | null> {
  const t = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
  if (!t || t.length > TITLE_MAX) throw new Error('bad_title');
  // `key` (a screen's own id for the thing, e.g. a Site health item) makes adding it twice one to-do, not two.
  // #984 PRE-PASS F3: a page path can make a long key; it is stored hashed (md5), so up to 2,000 characters is taken.
  const k = typeof key === 'string' && key.length > 0 && key.length <= 2000 ? key : null;
  const [row] = await db.query<{ id: string }>(
    `insert into todos (workspace_id, problem_key, area, tag, title, status)
     values ($1, 'board:you:' || coalesce(md5($3::text), gen_random_uuid()::text), $4, 'fix', $2, 'to_do')
     on conflict (workspace_id, problem_key) do nothing returning id`, [ws, t, k, ADDED_FROM[k?.split(':')[0] ?? ''] ?? 'tasks']);
  if (row) { const d = await todoDetail(db, ws, row.id); return d ? { ...d, existed: false } : null; }
  const [had] = await db.query<{ id: string }>(
    `select id from todos where workspace_id = $1 and problem_key = 'board:you:' || md5($2::text)`, [ws, k]);
  const d = had ? await todoDetail(db, ws, had.id) : null;
  return d ? { ...d, existed: true } : null;
}
