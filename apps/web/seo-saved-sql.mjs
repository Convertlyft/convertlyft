// SEO room wave 2, P2 — the Saved keywords list (GET /seo/saved).
//
// One row per saved keyword, with the figures we ALREADY hold for it: the
// newest stored research pull in the SAME COUNTRY that returned that exact
// keyword, and that pull's date as "last fetched". CPC and competition (wave 5)
// come from that SAME pull, so all four figures in a row share one date; a pull
// stored before they were kept holds none, and the row says "—", not 0. Nothing is bought to fill a
// row, and nothing is modelled: no stored figure, no figure. The rule is
// seo-demand-sql.mjs's (U4) — a figure read for another country is a real
// number about the wrong place, so it is never borrowed.
//
// `tracked` says whether the keyword is on a rank-tracking list in that
// country, because saving and tracking are two different decisions: saving is
// free, tracking is a check bought on a schedule.
//
// ONE PAGE AT A TIME, and each pull read ONCE (scale review, 2026-10-06). The
// first version looked up every saved keyword with its own lateral scan over
// every pull's results — 200 saved keywords x 20 pulls x 500 rows is two million
// rows expanded for one read — and sent the whole list. Now the pulls are
// expanded once, only for the keywords on the page, and DISTINCT ON keeps the
// newest. Params: $1 workspace, $2 page size, $3 offset, $4 tags (all must match).
//
// A separate route rather than a key on /seo/keywords, so that before
// migration 0223 is applied only this list fails to read, not keyword research.
// (No backticks in this file: the SQL lives in a template literal.)
/** Page size, offset and tag filter from the query string, clamped. */
export const SAVED_PAGE_MAX = 200;
export function savedPageParams(searchParams) {
  const int = (name, fallback) => {
    const n = Number.parseInt(searchParams.get(name) ?? '', 10);
    return Number.isFinite(n) ? n : fallback;
  };
  const limit = Math.min(SAVED_PAGE_MAX, Math.max(1, int('limit', 100)));
  const offset = Math.max(0, int('offset', 0));
  const tags = (searchParams.get('tags') ?? '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 10);
  return [limit, offset, tags];
}

export const SEO_SAVED_SQL = `
with listed as (
  select s.* from seo_saved_keywords s
   where s.workspace_id = $1 and s.tags @> $4::text[]),
page as (
  select * from listed order by saved_at desc, keyword limit $2 offset $3),
latest as (
  select distinct on (kr.location_code, r.item ->> 'keyword')
         kr.location_code, r.item ->> 'keyword' as keyword,
         case when jsonb_typeof(r.item -> 'volume') = 'number' then (r.item ->> 'volume')::numeric end as volume,
         case when jsonb_typeof(r.item -> 'kd') = 'number' then (r.item ->> 'kd')::numeric end as kd,
         case when jsonb_typeof(r.item -> 'cpc') = 'number' then (r.item ->> 'cpc')::numeric end as cpc,
         case when jsonb_typeof(r.item -> 'competition') = 'number' then (r.item ->> 'competition')::numeric end as competition,
         r.item ->> 'intent' as intent, kr.taken_on, kr.seed
    from seo_keyword_research kr
   cross join lateral jsonb_array_elements(kr.results) as r(item)
   where kr.workspace_id = $1
     and kr.location_code in (select location_code from page)
     and (kr.location_code, r.item ->> 'keyword') in (select location_code, keyword from page)
   order by kr.location_code, r.item ->> 'keyword', kr.taken_on desc, kr.read_at desc)
select json_build_object(
  'saved', (
    select coalesce(json_agg(json_build_object(
        'keyword', p.keyword, 'locationCode', p.location_code, 'languageCode', p.language_code,
        'tags', p.tags, 'savedAt', p.saved_at,
        'volume', f.volume, 'kd', f.kd, 'cpc', f.cpc, 'competition', f.competition, 'intent', f.intent,
        'fetchedOn', f.taken_on, 'fetchedFrom', f.seed,
        'tracked', exists (
          select 1 from seo_rank_targets t
           where t.workspace_id = p.workspace_id and t.location_code = p.location_code
             and p.keyword = any(t.keywords)))
        order by p.saved_at desc, p.keyword), '[]'::json)
    from page p
    left join latest f on f.location_code = p.location_code and f.keyword = p.keyword),
  'total', (select count(*) from listed),
  'all', (select count(*) from seo_saved_keywords where workspace_id = $1),
  'tags', (
    select coalesce(json_agg(json_build_object('tag', tag, 'n', n) order by tag), '[]'::json)
      from (select tag, count(*)::int as n
              from seo_saved_keywords, unnest(tags) as tag
             where workspace_id = $1 group by tag) c),
  'limit', $2::int,
  'offset', $3::int
) blob
`;
