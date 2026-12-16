// "You vs them" (GET /seo/competitor-compare), moved out of seo-room-reads.mjs at its 500-line ceiling (CVL-482 1.6).
import { ADDED_NOT_SEEN } from './seo-flow-competitors.mjs';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/**
 * THE ONE WINDOW the competitor scores are built from: per search and site, the newest stored sighting of the last
 * 30 days (seo-flow-chain.mjs serpSightings reads this same statement). $1 workspace, $2 market.
 * A sighting is dated by its check's own run_date (dataforseo-rank-collect.ts and seo-rank-sightings.mjs both write
 * the intent row's run_date), so s.run_date bounds the sightings by their (workspace_id, run_date) index too.
 */
const sightingsSql = (where) =>
  `select distinct on (lower(i.keyword), s.domain) lower(i.keyword) as keyword, s.domain, s.position, s.local_position, i.run_date::text as run_date
     from seo_competitor_sightings s join seo_rank_intents i on i.workspace_id = s.workspace_id and i.tag = s.tag
    where s.workspace_id = $1 and i.location_code = $2 and i.run_date >= current_date - 30 and s.run_date >= current_date - 30${where}
    order by lower(i.keyword), s.domain, i.run_date desc`;
export const RIVAL_SIGHTINGS_SQL = sightingsSql('');
/** The same window for the competitors in use only ($3), You vs them's hot read: the intents' (workspace_id, run_date)
 * range, then each tag's sightings through the primary key (workspace_id, tag, domain) with domain = any($3). */
const USED_SIGHTINGS_SQL = sightingsSql(' and s.domain = any($3::text[])');
const ANY_SIGHTING_SQL =
  `select exists (select 1 from seo_competitor_sightings s join seo_rank_intents i on i.workspace_id = s.workspace_id and i.tag = s.tag
                   where s.workspace_id = $1 and i.location_code = $2 and i.run_date >= current_date - 30 and s.run_date >= current_date - 30 and lower(i.keyword) = any($3::text[])) as any`;

/**
 * GET /seo/competitor-compare — you vs the competitors in use, on your money searches.
 *
 * CVL-482 1.6: a rival's figures come from the SAME source as Domains (seo_competitor_scores, which the chain builds
 * from RIVAL_SIGHTINGS_SQL plus the fallback pool), so where Domains says "4 of 19", You vs them says 4. Before, it
 * read only the newest check's tag, and a check that stored no rival positions (a Check now before 1.2) turned every
 * rival into 0 or "not read yet" while Domains still counted 4. Top 10 is counted off the same window (it is not a
 * scored column) and never passes the ranked count. "Not read yet" (null) only when no page in the window stored any
 * site at all. A pinned site no check has seen carries notSeen (1.5).
 */
export async function readCompetitorCompare(db, ws, market) {
  const used = await q(db,
    `select domain, shared_money, top3, avg_position, reason from seo_competitor_scores
      where workspace_id = $1 and location_code = $2 and used and lane = 'business'
      order by state = 'pinned' desc, score desc nulls last, domain`, [ws, market]);
  const money = await q(db, `select keyword from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and money`, [ws, market]);
  const moneySet = new Set(money.map((m) => m.keyword));
  const latest = await q(db,
    `select distinct on (lower(i.keyword)) lower(i.keyword) as keyword, i.position, i.status
       from seo_rank_intents i
      where i.workspace_id = $1 and i.location_code = $2 and i.status in ('ranked', 'not_seen') and lower(i.keyword) = any($3::text[])
      order by lower(i.keyword), i.run_date desc`, [ws, market, [...moneySet]]);
  const sightings = (used.length ? await q(db, USED_SIGHTINGS_SQL, [ws, market, used.map((r) => r.domain)]) : []).filter((s) => moneySet.has(s.keyword));
  const pooled = used.length
    ? (await q(db, `select keyword, domain, position from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'competitor' and fetched_at > now() - interval '30 days'`, [ws, market]))
      .filter((p) => moneySet.has(String(p.keyword).toLowerCase()))
    : [];
  const ranked = (positions) => positions.filter((x) => x != null);
  const you = (() => {
    const p = ranked(latest.map((l) => (l.status === 'ranked' ? l.position : null)));
    return { moneyRanked: p.length, top3: p.filter((x) => x <= 3).length, top10: p.filter((x) => x <= 10).length,
      avgPositionShared: p.length ? Math.round((p.reduce((a, b) => a + b, 0) / p.length) * 10) / 10 : null };
  })();
  // Nothing in the window stored any site on a money search (asked only when no rival in use was seen): "not read yet", never 0.
  const rivalsPending = used.length > 0 && sightings.length === 0 && pooled.length === 0
    && !(await q(db, ANY_SIGHTING_SQL, [ws, market, [...moneySet]]))[0]?.any;
  const best = (domain) => {
    const at = new Map();
    for (const s of sightings) if (s.domain === domain && s.position != null) at.set(s.keyword, s.position);
    for (const p of pooled) if (p.domain === domain && p.position != null && !at.has(String(p.keyword).toLowerCase())) at.set(String(p.keyword).toLowerCase(), p.position);
    return [...at.values()];
  };
  const none = { moneyRanked: null, top3: null, top10: null, avgPositionShared: null };
  const columns = [{ domain: 'you', ...you }, ...used.map((r) => ({
    domain: r.domain,
    ...(r.reason === ADDED_NOT_SEEN ? { notSeen: true } : {}),
    // A placeholder no check has seen (1.5) has nothing read: "not read yet", never 0 / 0 / 0.
    ...(rivalsPending || r.reason === ADDED_NOT_SEEN ? none : {
      moneyRanked: r.shared_money, top3: r.top3,
      top10: Math.min(r.shared_money, best(r.domain).filter((x) => x <= 10).length),
      avgPositionShared: r.avg_position == null ? null : Number(r.avg_position),
    }),
  }))];
  return { market, metrics: ['moneyRanked', 'top3', 'top10', 'avgPositionShared'], columns, ofMoney: latest.length, rivalsPending };
}
