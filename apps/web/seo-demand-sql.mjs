// SEO-FIXPLAN U4 (bug 9): the search volume this site already bought, for each
// tracked keyword in each market. One subquery, spliced into SEO_RANK_SQL as its
// demand key (seo-sql.mjs is at the 500-line limit, so the SQL lives here).
// Tested against the migrated schema in tests/seo-sql.test.ts.
//
// The Tracked table used to look for these in the keyword-research blob: first
// in its pull list, which carries a count and no rows, then in the single newest
// [removed when published: a note that named a real site or a private business detail]
// older one holds 12, so every row read as a dash over a figure we hold.
//
// THE SAME COUNTRY, NEVER ANOTHER. A pull is matched to a market on its location
// [removed when published: a note that named a real site or a private business detail]
// because it is a real number about the wrong place. Within one country the
// NEWEST pull holding the exact keyword wins, and its date and seed travel with
// it. Nothing is bought here and nothing is modelled: no exact match, no figure.
// (No backticks in this file: the SQL lives in a template literal.)
export const SEO_DEMAND_SQL = `
  select coalesce(json_agg(json_build_object(
      'keyword', d.keyword, 'locationCode', d.location_code, 'languageCode', d.language_code,
      'device', d.device, 'volume', d.volume, 'kd', d.kd, 'cpc', d.cpc, 'cpcCurrency', d.cpc_currency, 'takenOn', d.taken_on, 'seed', d.seed)
      order by d.location_code, d.language_code, d.device, d.keyword), '[]'::json)
  from (
    select distinct on (t.location_code, t.language_code, t.device, k.keyword)
           k.keyword, t.location_code, t.language_code, t.device,
           (r.item ->> 'volume')::numeric as volume,
           -- Wave 5 (A): difficulty and CPC off the SAME stored row, for the rank filters.
           -- Only a number travels; anything else is null, never a zero.
           case when jsonb_typeof(r.item -> 'kd') = 'number' then (r.item ->> 'kd')::numeric end as kd,
           case when jsonb_typeof(r.item -> 'cpc') = 'number' then (r.item ->> 'cpc')::numeric end as cpc,
           -- The currency only if the stored row names one; none is never filled in.
           case when jsonb_typeof(r.item -> 'currency') = 'string' then r.item ->> 'currency' end as cpc_currency,
           kr.taken_on, kr.seed
      from seo_rank_targets t
     cross join lateral unnest(t.keywords) as k(keyword)
      join seo_keyword_research kr
        on kr.workspace_id = t.workspace_id and kr.location_code = t.location_code
     cross join lateral jsonb_array_elements(kr.results) as r(item)
     where t.workspace_id = $1
       and r.item ->> 'keyword' = k.keyword
       and jsonb_typeof(r.item -> 'volume') = 'number'
     order by t.location_code, t.language_code, t.device, k.keyword, kr.taken_on desc, kr.read_at desc
  ) d`;
