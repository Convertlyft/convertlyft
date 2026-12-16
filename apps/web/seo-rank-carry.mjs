// CVL-388 S1 (Pane 4 pre-pass pp975): one reading per search per day for every rank chart. On a day a
// daily (top-10) and a weekly (depth-100) check both ran, the deeper one is the reading. A daily check
// that did not find a search proves only that it left the top 10: the last weekly reading is carried
// (from: 'weekly'); with none yet, its place is unknown ('past10'), never "not in 100" and never a drop.
import { norm } from './seo-flow-text.mjs';

const DEEP = 100;

/** rows: { keyword, run_date, depth, status: 'ranked'|'not_seen', position } → per keyword and day,
 *  { keyword, date, status: 'ranked'|'not_seen'|'past10', position, from? } in date order. */
export function carryDaily(rows) {
  const byKw = new Map();
  for (const r of rows) {
    const k = String(r.keyword ?? '').toLowerCase();
    if (!byKw.has(k)) byKw.set(k, []);
    byKw.get(k).push(r);
  }
  const out = [];
  for (const [keyword, list] of byKw) {
    const byDay = new Map();
    for (const r of list) {
      const d = String(r.run_date).slice(0, 10);
      const was = byDay.get(d);
      if (!was || Number(r.depth ?? 0) > Number(was.depth ?? 0)) byDay.set(d, r);
    }
    let deep = null;
    for (const date of [...byDay.keys()].sort()) {
      const r = byDay.get(date);
      const isDeep = Number(r.depth ?? 0) >= DEEP;
      if (isDeep) deep = r;
      if (r.status === 'ranked') out.push({ keyword, date, status: 'ranked', position: r.position, ...(isDeep ? { from: 'weekly' } : {}) });
      else if (isDeep) out.push({ keyword, date, status: 'not_seen', position: null, from: 'weekly' });
      else if (deep) out.push({ keyword, date, status: deep.status, position: deep.status === 'ranked' ? deep.position : null, from: 'weekly' });
      else out.push({ keyword, date, status: 'past10', position: null });
    }
  }
  return out;
}

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/**
 * CVL-399 #10d/#10f: per search (all of the market's with `keywords` null), the depth of its newest check when that
 * check did not find it — "not in the top N" with the N really read (the map and the chain keep 101 for it).
 */
export async function missDepths(db, ws, loc, keywords = null) {
  if (keywords && keywords.length === 0) return new Map();
  const rows = rowsOf(await db.query(
    `select distinct on (lower(keyword)) lower(keyword) as keyword, status, depth from seo_rank_intents
      where workspace_id = $1 and location_code = $2 and ($3::text[] is null or lower(keyword) = any($3::text[])) and status in ('ranked', 'not_seen')
      order by lower(keyword), run_date desc, depth desc`, [ws, loc, keywords ? keywords.map((k) => String(k).toLowerCase()) : null]));
  return new Map(rows.filter((r) => r.status === 'not_seen' && r.depth != null).map((r) => [r.keyword, Number(r.depth)]));
}

/** CVL-388 S1: a daily "not in the top 10" reads as the latest weekly (depth-100) position, when that
 *  check found it, so a search past 10 never shows as a drop between weekly checks. */
const carriedSql = (alias, at) => `left join lateral (select d.position, d.status as weekly_status, d.run_date as weekly_date from seo_rank_intents d
     where d.workspace_id = $1 and d.location_code = $2 and lower(d.keyword) = ${alias}.keyword and d.depth >= 100
       and d.status in ('ranked', 'not_seen') and d.run_date <= ${at} and ($4::text is null or d.language_code = $4) and ($5::text is null or d.device = $5)
     order by d.run_date desc limit 1) w_${alias} on ${alias}.status = 'not_seen' and ${alias}.depth < 100`;
/**
 * Each tracked search's reading and the one it is compared with.
 * S1-3 (live 5be66f0b): a day can hold a daily top-10 check AND the weekly depth-100 check. The day's
 * reading is the deepest; a daily miss carries the latest weekly. A reading that came from a weekly check
 * (that day or carried) is labelled weekly and compared with the PREVIOUS weekly reading; a top-10 reading
 * with the reading about 28 days before. A move is drawn only between two positions (deltaOf).
 */
export async function rankPairs(db, ws, loc, keywords, m = null) {
  if (!keywords.length) return [];
  return rowsOf(await db.query(
    `with raw as (
       select distinct on (lower(keyword)) lower(keyword) as keyword, tag, run_date::text as run_date, status, position, result_url, serp_item_types, device, depth
         from seo_rank_intents where workspace_id = $1 and location_code = $2 and lower(keyword) = any($3::text[]) and status in ('ranked', 'not_seen')
          and ($4::text is null or language_code = $4) and ($5::text is null or device = $5)
        order by lower(keyword), run_date desc, depth desc),
     latest as (
       select r.keyword, r.tag, r.run_date, r.result_url, r.serp_item_types, r.device, r.depth, r.status as raw_status,
              coalesce(w_r.weekly_status, r.status) as status,
              case when w_r.weekly_status is not null then w_r.position else r.position end as position,
              (r.depth >= 100 or w_r.weekly_status is not null) as weekly,
              case when r.depth >= 100 then r.run_date::date else w_r.weekly_date end as weekly_date,
              -- CVL-388 S1: a daily miss no weekly check has read yet: past 10, place unknown.
              (r.status = 'not_seen' and r.depth < 100 and w_r.weekly_status is null) as beyond10
         from raw r ${carriedSql('r', 'r.run_date::date')}),
     prev_weekly as (
       select distinct on (lower(i.keyword)) lower(i.keyword) as keyword, i.status, i.position, i.run_date::text as run_date
         from seo_rank_intents i join latest l on l.keyword = lower(i.keyword) and l.weekly
        where i.workspace_id = $1 and i.location_code = $2 and i.status in ('ranked', 'not_seen') and i.depth >= 100 and i.run_date < l.weekly_date
          and ($4::text is null or i.language_code = $4) and ($5::text is null or i.device = $5)
        order by lower(i.keyword), i.run_date desc),
     prev_daily as (
       select distinct on (lower(i.keyword)) lower(i.keyword) as keyword, i.status, i.position, i.run_date::text as run_date
         from seo_rank_intents i join latest l on l.keyword = lower(i.keyword) and not l.weekly
        where i.workspace_id = $1 and i.location_code = $2 and i.status in ('ranked', 'not_seen') and i.run_date <= l.run_date::date - 28
          and ($4::text is null or i.language_code = $4) and ($5::text is null or i.device = $5)
        order by lower(i.keyword), i.run_date desc, i.depth desc),
     -- CVL-399 #10c: the check right before the latest one (the deepest reading of its day), to tell a one-day sighting.
     prev_check as (
       select distinct on (lower(i.keyword)) lower(i.keyword) as keyword, i.status, i.depth
         from seo_rank_intents i join latest l on l.keyword = lower(i.keyword)
        where i.workspace_id = $1 and i.location_code = $2 and i.status in ('ranked', 'not_seen') and i.run_date < l.run_date::date
          and ($4::text is null or i.language_code = $4) and ($5::text is null or i.device = $5)
        order by lower(i.keyword), i.run_date desc, i.depth desc)
     select l.*, (l.weekly and l.status = 'ranked') as from_weekly, (l.weekly and l.status = 'not_seen') as weekly_not_seen,
            pc.status as prev_check_status, pc.depth as prev_check_depth, l.weekly_date::text as weekly_day,
            coalesce(pw.status, pd.status) as prev_status, coalesce(pw.position, pd.position) as prev_position, coalesce(pw.run_date, pd.run_date) as prev_date,
            (pw.status is not null) as prev_weekly
       from latest l left join prev_weekly pw using (keyword) left join prev_daily pd using (keyword) left join prev_check pc using (keyword)`,
    [ws, loc, keywords.map((k) => String(k).toLowerCase()), m?.language_code ?? null, m?.device ?? null]));
}
export const pos = (status, p) => (status === 'ranked' ? p : null);
const isUnconfirmed = (r) => r.raw_status === 'ranked' && r.status === 'ranked' && r.prev_check_status === 'not_seen'
  && r.position != null && Number(r.position) <= Number(r.prev_check_depth);

export const deltaOf = (r) => {
  // S1-3: a move is drawn only between two positions. A miss (past 10 with no deep check, or not in the
  // top 100) is not a number, so it moves nowhere we can measure. Positive = moved up.
  if (r.status !== 'ranked' || r.prev_status !== 'ranked' || r.position == null || r.prev_position == null) return null;
  return r.prev_position - r.position;
};

/**
 * S1-1: what a search's position reads as, on every screen that shows one (Rankings, the export, the
 * keyword page, Keywords): the weekly carried over a daily miss; null with no `from` is past the top 10
 * with no deep check yet. Never "not in 100" off a top-10 check. r: a rankPairs row.
 */
export function rankRowOf(r) {
  return {
    position: pos(r.status, r.position),
    ...(r.from_weekly ? { from: 'weekly' } : r.weekly_not_seen ? { from: 'weekly', checkedTo: 100 } : {}),
    // CVL-399 #10e: the day of the depth-100 check behind checkedTo (a carried one can be days older than checkedOn).
    ...(r.weekly_not_seen && r.weekly_day ? { checkedToOn: r.weekly_day } : {}),
    // CVL-399 #10d/#10f: how deep the check that did not find it read — 10 for a daily miss, 100 for a deep one — the
    // one "not found" field cvl_seo_rank and cvl_seo_keywords share (position stays null here and 101 there).
    ...(r.status === 'not_seen' ? { notFoundInTop: r.weekly ? DEEP : Number(r.depth) || null } : {}),
    // CVL-399 #10c: seen on this check only — the check before it read that deep and did not find it. One reading is
    // not a move yet: the next check confirms it or not.
    ...(isUnconfirmed(r) ? { unconfirmed: true } : {}),
    // S1-3 (Orchestrator): into or out of the top 100 between two weekly checks is no number, but it is news.
    ...(r.prev_weekly && r.from_weekly && r.prev_status === 'not_seen' ? { change: 'entered_top100' }
      : r.prev_weekly && r.weekly_not_seen && r.prev_status === 'ranked' ? { change: 'left_top100' } : {}),
    delta: deltaOf(r),
  };
}

/** S1-1: the tracked market's rank rows for these searches, keyed by search, as Rankings reads them. */
export async function rankRowsFor(db, ws, loc, keywords) {
  const [t] = rowsOf(await db.query(
    `select language_code, device, keywords from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, loc]));
  const pairs = t ? await rankPairs(db, ws, loc, keywords, t) : [];
  const out = new Map(pairs.map((r) => [r.keyword, rankRowOf(r)]));
  // QA-071: tracked here but never checked yet, as Rankings lists it ("waiting for first check").
  const tracked = new Set((t?.keywords ?? []).map((k) => String(k).toLowerCase()));
  for (const k of keywords.map((x) => String(x).toLowerCase())) if (tracked.has(k) && !out.has(k)) out.set(k, { position: null, pending: true, delta: null });
  return out;
}

/** S1-3: a move between two weekly checks that is no number: into or out of the top 100 (screen and export). */
export const CHANGE_WORDS = Object.freeze({ entered_top100: 'new in top 100', left_top100: 'dropped out of top 100' });

// CVL-482 1.7 (owner Q4 words, copied from owner-words.ts SEO_EMPTY and pinned by apps/web/tests/seo-empty-cells.test.ts:
// this plain-ESM module cannot import a .ts file). A miss reads as deep as the check that missed it read.
export const BEYOND_TOP_10 = 'beyond top 10';
export const NOT_IN_TOP_100 = 'not in top 100';
/** A position past the checked depth (the stored 101, kept for scoring) in words: notFoundInTop 10 → "beyond top 10",
 *  else "not in top 100". Any other position is returned as it is. r: { position, notFoundInTop? } */
export const missWords = (r) => (r?.position > 100 ? (Number(r.notFoundInTop) > 0 && Number(r.notFoundInTop) <= 10 ? BEYOND_TOP_10 : NOT_IN_TOP_100) : r?.position);

/**
 * CVL-446 #8a: figures for searches the list holds no volume for, from the newest stored cvl_seo_keyword_metrics
 * answer for this site and market (seo_research_results, 0247) whose row for that search carries a volume: bought
 * once, never bought again to fill the list. Keywords match as the list writes them (norm). The newest 50 answers
 * are read. The list's sort stays on its own column, so a filled row keeps its place among the rows with no volume.
 */
export async function boughtMetrics(db, ws, market, keywords, { languageCode = null, since = null } = {}) {
  if (keywords.length === 0) return new Map();
  const want = new Set(keywords.map(norm));
  // CVL-446 #8: `languageCode` and `since` (an ISO time) narrow it to one language and a freshness window.
  const res = await db.query(
    `select result->'rows' as rows, fetched_at::date::text as on, fetched_at from seo_research_results
      where workspace_id = $1 and tool = 'cvl_seo_keyword_metrics' and (args->>'location_code')::int = $2
        and ($3::text is null or args->>'language_code' = $3) and ($4::timestamptz is null or fetched_at >= $4::timestamptz)
      order by fetched_at desc limit 50`, [ws, market, languageCode, since]);
  const answers = Array.isArray(res) ? res : res?.rows ?? [];
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = new Map();
  for (const a of answers) {
    for (const r of Array.isArray(a.rows) ? a.rows : []) {
      const k = norm(String(r?.keyword ?? ''));
      if (!want.has(k) || out.has(k) || num(r.volume) === null) continue;
      out.set(k, { volume: Math.round(r.volume), difficulty: num(r.difficulty), intent: typeof r.intent === 'string' ? r.intent : null, on: a.on, at: new Date(a.fetched_at).toISOString() });
    }
  }
  return new Map(keywords.map((k) => [k, out.get(norm(k))]).filter(([, v]) => v));
}

// CVL-463: the provider's own label, kept in the enrichment store, said beside an intent read off the results page.
export const PROVIDER_INTENT = `(select e.intent from seo_keyword_enrichment e where e.workspace_id = seo_keyword_page_map.workspace_id and e.location_code = seo_keyword_page_map.location_code and e.keyword = seo_keyword_page_map.keyword) as provider_intent`;

/**
 * CVL-446 #8a: all three figures from one source, never mixed: the bought answer's when the list holds no volume.
 * volumeFrom names where they came from (null: the list's own, or none).
 */
export function figuresFor(r, b) {
  // CVL-463 (owner 2026-10-31): an intent read off the stored results page stands over any provider label, stored or
  // bought, and the provider's is said beside it.
  const fromPage = r.intent_source === 'results_page';
  const provider = (b ? b.intent : fromPage ? r.provider_intent : r.intent) ?? null;
  const said = { intentSource: fromPage ? 'results_page' : provider ? 'provider' : null, providerIntent: provider };
  if (b) return { volume: b.volume, difficulty: b.difficulty, intent: fromPage ? r.intent : b.intent, volumeFrom: 'keyword_metrics', volumeOn: b.on ?? null, ...said };
  return { volume: r.volume ?? null, difficulty: r.difficulty ?? null, intent: r.intent ?? null, volumeFrom: null, volumeOn: null, ...said };
}

/**
 * CVL-446 #8: the chain's keywords step copies figures this site bought with cvl_seo_keyword_metrics (same market and
 * language, within `days`) into seo_keyword_enrichment instead of buying them again. Each keeps the time it was bought,
 * so its clock is not restarted, and no month-by-month trend ('[]', never an older purchase's). Answers the keywords.
 */
export async function copyBoughtMetrics(db, ws, loc, languageCode, keywords, days, now = new Date()) {
  const bought = [...(await boughtMetrics(db, ws, loc, keywords, { languageCode, since: new Date(now.getTime() - days * 86_400_000).toISOString() }))];
  if (bought.length === 0) return [];
  await db.query(
    `insert into seo_keyword_enrichment (workspace_id, location_code, keyword, volume, difficulty, intent, monthly, fetched_at)
     select $1, $2, r.keyword, r.volume, r.difficulty, r.intent, '[]'::jsonb, r.at
       from jsonb_to_recordset($3::jsonb) as r(keyword text, volume int, difficulty int, intent text, at timestamptz)
     on conflict (workspace_id, location_code, keyword) do update set volume = excluded.volume, difficulty = excluded.difficulty,
       intent = excluded.intent, monthly = excluded.monthly, fetched_at = excluded.fetched_at`,
    [ws, loc, JSON.stringify(bought.map(([keyword, b]) => ({ keyword, volume: b.volume, difficulty: b.difficulty == null ? null : Math.round(b.difficulty), intent: b.intent, at: b.at })))]);
  return bought.map(([keyword]) => keyword);
}
