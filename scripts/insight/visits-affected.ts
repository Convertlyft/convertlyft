/**
 * CVL-889 S9: the weekly run's read of each finding's visits affected (packages/db/src/insight/visits-affected.ts
 * says which visits each rule's problem touched). Site and signal scopes are counted from the window the rule fired
 * on; a page scope is the visits that viewed its pages over that window, read here from session_paths (0407: one row
 * per visit and path). Visits, never people: one person's two visits count 2.
 */
import type { PgDriver } from '../../packages/db/src/driver';
import type { Insight, SignalSet } from '../../packages/db/src/insight/types';
import { countVisits, scopeOf } from '../../packages/db/src/insight/visits-affected';
import { REPORT_TZ } from '../../apps/web/report-tz-sql.mjs';
import { blob } from './windows';

/** The path normalisation session_paths is matched with (autoconfig.ts WINDOW_VISIT_PATHS, mappings.ts). */
const NORM = (x: string) => `regexp_replace(split_part(split_part(lower(${x}), '?', 1), '#', 1), '/+$', '')`;
const norm = (p: string) => p.toLowerCase().split('?')[0]!.split('#')[0]!.replace(/\/+$/, '');

/**
 * The window's visits (report days $2..$3, own visits, bots and non-visits out: the VISIT predicate) that viewed any
 * page of each set ($4 the set's index, $5 its page). Only the asked pages' rows are kept before the count, which
 * [removed when published: a note that named a real site or a private business detail]
 * a per-visit index read; timed on prod 13 Nov 02:30Z.
 */
export const PATH_VISITS_SQL = `
with s as (select session_id from sessions
    where workspace_id = $1 and not is_internal and is_visit and not likely_bot
      and started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
      and started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}),
p as (select sp.session_id, ${NORM('sp.path')} path
    from s join session_paths sp on sp.workspace_id = $1 and sp.session_id = s.session_id
    where ${NORM('sp.path')} = any($5::text[])),
w as (select * from unnest($4::int[], $5::text[]) as w(i, path))
select coalesce((select json_object_agg(i, n) from (
  select w.i, count(distinct p.session_id) n from w join p on p.path = w.path group by w.i) x), '{}'::json) blob`;

export async function pathVisits(db: PgDriver, ws: string, from: string, to: string, sets: string[][]): Promise<number[]> {
  if (sets.length === 0) return [];
  const idx: number[] = [];
  const paths: string[] = [];
  sets.forEach((set, i) => { for (const p of new Set(set.map(norm))) { idx.push(i); paths.push(p); } });
  const got = (await blob(db, PATH_VISITS_SQL, [ws, from, to, idx, paths])) ?? {};
  return sets.map((_, i) => Number(got[i] ?? 0));
}

/**
 * Each finding's visits affected, by stable key: a number, or null when its problem is not a set of visits. A page
 * read that fails leaves its findings out (the row says "visits not counted") and never fails the run.
 */
export async function visitsAffected(db: PgDriver, ws: string, insights: Insight[], windowOf: (ruleId: string) => SignalSet): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const pages = new Map<string, { from: string; to: string; keys: string[]; sets: string[][] }>();
  for (const i of insights) {
    const set = windowOf(i.ruleId);
    const scope = scopeOf(i, set);
    if (scope.kind !== 'paths') { out.set(i.stableKey, countVisits(scope, set)); continue; }
    const at = `${set.windowFrom}|${set.windowTo}`;
    const g = pages.get(at) ?? { from: set.windowFrom, to: set.windowTo, keys: [], sets: [] };
    g.keys.push(i.stableKey);
    g.sets.push(scope.paths);
    pages.set(at, g);
  }
  for (const g of pages.values()) {
    try {
      const n = await pathVisits(db, ws, g.from, g.to, g.sets);
      g.keys.forEach((k, j) => out.set(k, n[j]!));
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', message: 'visits affected read failed', workspace: ws, error: String(error).slice(0, 300) }));
    }
  }
  return out;
}
