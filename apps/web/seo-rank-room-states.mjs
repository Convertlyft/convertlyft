// App touch-ups #10 (2026-10-11) — the Rank tracking room's states, read from
// stored rows only (no vendor call): when the next check runs, checks from a
// market the site no longer tracks, keywords never found, and where each
// tracked keyword came from (0274).
import { effectiveSchedule, nextRankCheck } from './src/dashboard/seo/room/markets.js';
import { planRankCadence } from './seo-allowances.mjs';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/** "Never found": at least this many checks, every one `not_seen` (owner spec #10). */
export const NEVER_FOUND_MIN_CHECKS = 3;

/** 0274 may not be applied yet: its table missing is "no record", never a failed read. */
const orNone = (error) => { if (error?.code === '42P01') return []; throw error; };

/**
 * Per keyword of one market: how many checks saw it or looked for it, and
 * whether every one was `not_seen`. Answers keyword → { checks, depth } for
 * the keywords never found on at least NEVER_FOUND_MIN_CHECKS checks.
 */
async function neverFound(db, ws, m, keywords) {
  if (!keywords.length) return new Map();
  const rows = await q(db,
    `select lower(keyword) as keyword, count(distinct run_date)::int as checks, bool_and(status = 'not_seen') as never, min(depth)::int as depth
       from seo_rank_intents
      where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
        and lower(keyword) = any($5::text[]) and status in ('ranked', 'not_seen')
      group by 1`,
    [ws, m.location_code, m.language_code, m.device, keywords]);
  return new Map(rows.filter((r) => r.never && r.checks >= NEVER_FOUND_MIN_CHECKS).map((r) => [r.keyword, { checks: r.checks, depth: r.depth }]));
}

/** keyword → { source, addedAt } for the market's tracked keywords that have a record. */
async function origins(db, ws, m, keywords) {
  if (!keywords.length) return new Map();
  const rows = await q(db,
    `select keyword, source, to_char(added_at at time zone 'UTC', 'YYYY-MM-DD') as added_at from seo_rank_keyword_meta
      where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4 and keyword = any($5::text[])`,
    [ws, m.location_code, m.language_code, m.device, keywords]).catch(orNone);
  return new Map(rows.map((r) => [r.keyword, { source: r.source, addedAt: r.added_at }]));
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * current market). The most recent such market, its latest reading per keyword,
 * labelled with the market it was taken in and the one the site moved to.
 * `switchedOn` is when the new market was added, and null when that was never
 * stored (markets added before 0274) — never a guessed date.
 */
async function earlierChecks(db, ws, primary) {
  const [old] = await q(db,
    `select i.location_code, i.language_code, i.device, count(distinct i.run_date)::int as checks, max(i.run_date)::text as last_check
       from seo_rank_intents i
      where i.workspace_id = $1 and i.status in ('ranked', 'not_seen')
        and not exists (select 1 from seo_rank_targets t where t.workspace_id = i.workspace_id and t.location_code = i.location_code
                          and t.language_code = i.language_code and t.device = i.device)
      group by 1, 2, 3 order by max(i.run_date) desc limit 1`, [ws]);
  if (!old) return null;
  const latest = await q(db,
    `select distinct on (lower(keyword)) lower(keyword) as keyword, status, position, depth, run_date::text as run_date
       from seo_rank_intents where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4 and status in ('ranked', 'not_seen')
      order by lower(keyword), run_date desc limit 500`, [ws, old.location_code, old.language_code, old.device]);
  const never = await neverFound(db, ws, old, latest.map((r) => r.keyword));
  const created = primary.created_at ? String(primary.created_at).slice(0, 10) : null;
  return {
    market: { locationCode: Number(old.location_code), languageCode: old.language_code, device: old.device },
    switchedTo: { locationCode: Number(primary.location_code), languageCode: primary.language_code, device: primary.device, name: primary.location_name ?? null },
    switchedOn: created && created > old.last_check ? created : null,
    checks: old.checks,
    lastCheck: old.last_check,
    rows: latest
      .map((r) => ({ keyword: r.keyword, position: r.status === 'ranked' ? r.position : null, depth: r.depth, checkedOn: r.run_date, neverFound: never.get(r.keyword) ?? null }))
      .sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || a.keyword.localeCompare(b.keyword)),
  };
}

/**
 * Everything the room adds about one market `t` (a seo_rank_targets row with
 * created_at, is_primary and schedule) beyond its positions.
 */
export async function rankRoomStates(db, ws, t, keywords, { lastCheck, now = new Date() } = {}) {
  if (!t) return { next: { nextCheck: null, nextCheckAt: null, firstCheck: false }, earlier: null, never: new Map(), origin: new Map() };
  const lower = keywords.map((k) => String(k).toLowerCase());
  const [ran] = await q(db,
    `select exists (select 1 from operator_runs where workspace_id = $1 and run_type = 'seo_rank_batch' and attempt > 0) as ran`, [ws]);
  // CVL-388: the cadence the job buys on (the plan's, under pricing v2), and no date for a market with no keywords.
  const planCadence = await planRankCadence(async (sql, p) => (await q(db, sql, p))[0], ws);
  const schedule = effectiveSchedule(t.schedule, planCadence);
  const nextCheckAt = nextRankCheck({ schedule, keywordCount: lower.length, now, siteRanBefore: Boolean(ran?.ran) });
  return {
    next: { nextCheck: nextCheckAt ? nextCheckAt.slice(0, 10) : null, nextCheckAt, firstCheck: !lastCheck && lower.length > 0, schedule, keywordCount: lower.length },
    // Shown on the market the site moved TO: the primary.
    earlier: t.is_primary ? await earlierChecks(db, ws, t) : null,
    never: await neverFound(db, ws, t, lower),
    origin: await origins(db, ws, t, lower),
  };
}
