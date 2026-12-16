// CVL-461 S21 — WHAT CHANGED, COUNTED ONCE. The newest compared crawl's changes (seo-change-alerts.mjs CHANGES_SQL)
// as the owner's own: findings fixed and new and the pages they were on, our checker's updates and the types the room
// does not show yet counted apart (the S20 split, the room's noise filter, roomShows — History's own gates). The SEO
// Overview card and its MCP twin read this; S21's bell and briefing are to read the same.
import { isNoiseCheck } from './seo-audit-noise.mjs';
import { roomShows } from './seo-room-findings.mjs';

export const CHANGE_PUSH_FLAG = 'seo_change_push';
/** Compared crawls looked back over for a finding that goes and comes (D13's "varies between crawls"). */
export const UNSTEADY_CRAWLS = 5;

/**
 * The finding types where one of the site's own pages went AND came back (no longer detected, and detected again —
 * the cron's word for a return) within the last UNSTEADY_CRAWLS compared crawls up to run `run` (an SQL alias; it
 * counts itself while its answer is being written): "varies between crawls". A problem first seen and then fixed is
 * not one. Worked out once, when the crawl is compared (seo-change-alerts.mjs record), and stored with its answer as
 * `unsteady`; its changes are then held — never counted as fixed or new on any surface — and History lists them apart.
 */
export const unsteadySql = (run) => `(select coalesce(jsonb_agg(u.issue_id order by u.issue_id), '[]'::jsonb) from (
    select distinct p.issue_id from (
      select a.issue_id, a.url from seo_change_alerts a
       where (a.cause is null or a.cause = 'site')
         and a.run_id in (select x.id from seo_audit_runs x where x.workspace_id = ${run}.workspace_id and x.status = 'done' and x.source <> 'list'
                            and (x.changes ->> 'state' = 'compared' or x.id = ${run}.id) and x.started_at <= ${run}.started_at
                          order by x.started_at desc limit ${UNSTEADY_CRAWLS})
       group by a.issue_id, a.url
      having bool_or(a.change = 'no_longer_detected') and bool_or(a.change = 'detected_again')) p) u)`;

/** `{ runId, startedAt, baseStartedAt, fixed: { findings, pages }, new: { findings, pages }, checker, withheld, held,
 *  varies }`, or null when the newest crawl was not compared (yet, or could not be). `held`: the pages of findings that
 *  vary between crawls, `varies` their ids — counted as neither fixed nor new. */
export function changeSummary(changes) {
  const answer = changes?.answer;
  if (!answer || answer.state !== 'compared') return null;
  const build = changes.crawler ?? null;
  const fixed = { findings: 0, pages: 0 };
  const fresh = { findings: 0, pages: 0 };
  let checker = 0;
  let unverified = 0;
  let withheld = 0;
  let held = 0;
  const unsteady = new Set(Array.isArray(answer.unsteady) ? answer.unsteady.map(String) : []);
  const varies = new Set();
  for (const g of Array.isArray(changes.groups) ? changes.groups : []) {
    const id = String(g?.issueId ?? '');
    if (!id || isNoiseCheck(id)) continue;
    const own = Number(g.ownPages ?? 0);
    if (!roomShows(id, build)) { withheld += own; continue; }
    checker += Number(g.checker ?? 0);
    unverified += Number(g.unverified ?? 0);
    if (!(own > 0)) continue;
    if (unsteady.has(id)) { held += own; varies.add(id); continue; }
    const into = g.change === 'no_longer_detected' ? fixed : g.change === 'detected' || g.change === 'detected_again' ? fresh : null;
    if (into) { into.findings++; into.pages += own; }
  }
  return { runId: changes.runId ?? null, startedAt: changes.startedAt ?? null, baseStartedAt: changes.base?.startedAt ?? null,
    fixed, new: fresh, checker, unverified, withheld, held, varies: [...varies].sort() };
}

/**
 * One crawl's changes in the shape CHANGES_SQL (seo-change-alerts.mjs) gives History, by run: `$1` the workspace,
 * `$2` the run id. Its own text so this module stays light enough for the bell's sweep (apps/connect-server) to
 * import; tests/s21-change-summary.test.ts holds its counts equal to History's on the same stored crawl.
 */
export const RUN_CHANGES_SQL = `select json_build_object(
    'runId', r.id, 'startedAt', r.started_at, 'answer', r.changes, 'crawler', r.summary -> 'crawler',
    'base', (select json_build_object('id', b.id, 'startedAt', b.started_at)
               from seo_audit_runs b where b.workspace_id = r.workspace_id and b.id::text = r.changes ->> 'baseRunId'),
    'groups', (select coalesce(json_agg(json_build_object('change', g.change, 'issueId', g.issue_id, 'pages', g.n,
                  'ownPages', g.own_n, 'checker', g.checker_n, 'unverified', g.unverified_n)), '[]'::json)
                 from (select a.change, a.issue_id, count(*)::int as n,
                              count(*) filter (where a.cause is null or a.cause = 'site')::int as own_n,
                              count(*) filter (where a.cause = 'checker')::int as checker_n,
                              count(*) filter (where a.cause = 'unverified')::int as unverified_n
                         from seo_change_alerts a where a.run_id = r.id group by a.change, a.issue_id) g)) as c
  from seo_audit_runs r where r.workspace_id = $1 and r.id = $2`;

const rowsOf = async (db, sql, p) => { const r = await db.query(sql, p); return Array.isArray(r) ? r : r?.rows ?? []; };

/** seo_change_push, off its runtime_flags row (a missing table or row reads off). */
export async function changePushOn(db) {
  try { return (await rowsOf(db, 'select enabled from runtime_flags where name = $1', [CHANGE_PUSH_FLAG]))[0]?.enabled === true; } catch { return false; }
}

/** One crawl's summary (see changeSummary), or null. */
export async function readRunChangeSummary(db, ws, runId) {
  const [row] = await rowsOf(db, RUN_CHANGES_SQL, [ws, runId]);
  return changeSummary(row?.c ?? null);
}

/** The workspace's newest crawl's summary — the crawl History shows (done, not a list re-check), or the newest that
 *  started before `before` (an ISO time: a briefing's own period) — or null; null too while seo_change_push is off. */
export async function readChangeSummary(db, ws, before = null) {
  if (!(await changePushOn(db))) return null;
  const [last] = await rowsOf(db, `select id from seo_audit_runs where workspace_id = $1 and status = 'done' and source <> 'list'
    and ($2::timestamptz is null or started_at < $2::timestamptz) order by started_at desc limit 1`, [ws, before]);
  return last ? readRunChangeSummary(db, ws, last.id) : null;
}

const num = (n) => Number(n).toLocaleString('en');
/** "Since last scan: 3 fixed on 40 pages · 2 new" — the Overview card's line and the bell's, in one place. */
export function sinceLastScanLine(c) {
  const fixed = `${num(c.fixed.findings)} fixed${c.fixed.findings ? ` on ${num(c.fixed.pages)} ${c.fixed.pages === 1 ? 'page' : 'pages'}` : ''}`;
  return `Since last scan: ${fixed} · ${num(c.new.findings)} new`;
}

/** D13: a compare that found nothing fixed and nothing new is said on no channel. */
export const somethingChanged = (c) => Boolean(c) && (c.fixed.findings > 0 || c.new.findings > 0);

/** The operator briefing's copy of the summary (D25: the Monday narration quotes these, never counts its own), or null
 *  while seo_change_push is off or nothing was compared. */
export async function briefingChanges(db, ws, before = null) {
  const c = await readChangeSummary(db, ws, before);
  if (!c) return null;
  return { since_last_scan: sinceLastScanLine(c), fixed: c.fixed, new: c.new, varies_between_crawls: c.varies, held_pages: c.held,
    our_check_updates: c.checker, unverified_check_updates: c.unverified, crawl_started_at: c.startedAt, compared_with: c.baseStartedAt,
    note: 'The only source for what the site fixed or broke since its last scan. Our check updates are neither.' };
}
