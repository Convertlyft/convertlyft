// SEO wave 2, R4 — the two FREE reads behind P6 and P8: what was bought, read
// back from our own database. Separate routes rather than keys on
// /seo/backlinks and /seo/ai, so a failure here (or a database the 0224
// migration has not reached yet) costs the lists their card and nothing else:
// the backlink counts and the AI check still read.
//
// $1 = workspace uuid (the lists read also takes $2, below); one JSON blob row out; tested on the migrated schema
// (apps/web/tests/seo-authority-store.test.ts). No backtick may appear in a
// comment inside the SQL below: it would end the template literal.

import { normaliseDomain } from './seo-client.mjs';
import { DOMAIN_RE } from './seo-guards.mjs';

// P6 — the newest bought list of each kind (Sites, Links, Your pages), for
// ONE target. Wave 4 (unit A, 0227): the owner can buy the lists for a rival
// or any domain typed in, so the read takes the target as $2 (validated by
// backlinkListParams; null = the tracked site, normalised as the press
// normalises it: trimmed, lower case, no trailing dot, no www.). Alongside,
// the picker's choices, all bounded: the tracked rivals, the ten suggested
// rivals with the most shared keywords, and the 50 targets most recently
// bought for (whose lists reread free).
export const SEO_BACKLINK_LISTS_SQL = `
with site as (
  select regexp_replace(regexp_replace(lower(btrim(target_domain)), '[.]$', ''), '^www[.]', '') as domain
    from seo_rank_targets where workspace_id = $1
   order by is_primary desc, location_code, language_code, device
   limit 1),
picked as (select coalesce($2::text, (select domain from site)) as target)
select json_build_object(
  'site', (select domain from site),
  'target', (select target from picked),
  'lists', (
    select coalesce(json_object_agg(kind, json_build_object(
        'takenOn', taken_on, 'target', target, 'total', total_count, 'rows', rows)), '{}'::json)
    from (
      select distinct on (kind) kind, taken_on, target, total_count, rows
        from seo_backlink_lists
       where workspace_id = $1 and target = (select target from picked)
       order by kind, taken_on desc, read_at desc) newest),
  'tracked', (
    select coalesce(json_agg(domain order by domain), '[]'::json)
      from seo_competitors where workspace_id = $1 and tier in ('primary', 'secondary')),
  'suggested', (
    select coalesce(json_agg(domain order by n desc nulls last, domain), '[]'::json)
      from (select domain, labs_intersections n from seo_competitors
             where workspace_id = $1 and tier = 'suggested'
             order by labs_intersections desc nulls last, domain limit 10) s),
  'stored', (
    select coalesce(json_agg(json_build_object('target', target, 'takenOn', last) order by last desc, target), '[]'::json)
      from (select target, max(taken_on) last from seo_backlink_lists
             where workspace_id = $1 and kind <> 'history'
             group by target order by max(taken_on) desc, target limit 50) b)
) blob
`;

// P8 — the last ten questions asked, newest first, each with its answers in
// the order the assistants were asked. The prompt text is the owner's own.
export const SEO_PROMPTS_SQL = `
select json_build_object(
  'runs', (
    select coalesce(json_agg(json_build_object(
        'runId', r.run_id, 'takenOn', r.taken_on, 'prompt', r.prompt, 'lookFor', r.look_for,
        'answers', r.answers) order by r.asked_at desc), '[]'::json)
    from (
      select n.run_id, n.asked_at, min(a.taken_on) taken_on, min(a.prompt) prompt, min(a.look_for) look_for,
             json_agg(json_build_object(
               'model', a.model, 'modelName', a.model_name, 'status', a.status, 'webSearch', a.web_search,
               'answer', a.answer, 'citations', a.citations, 'mentioned', a.mentioned,
               -- Wave 4 (B, 0229), read so the route stands before the column exists.
               'country', to_jsonb(a) ->> 'country')
               order by a.asked_at, a.model) answers
        from (
          -- BOUNDED FIRST (scale review): the newest ten questions inside the
          -- window, picked off idx_seo_prompt_runs_ws_asked, and only then
          -- are their answers read and aggregated.
          select run_id, max(asked_at) asked_at
            from seo_prompt_runs
           where workspace_id = $1 and asked_at > now() - interval '90 days'
           group by run_id
           order by max(asked_at) desc
           limit 10) n
        join seo_prompt_runs a on a.workspace_id = $1 and a.run_id = n.run_id
       group by n.run_id, n.asked_at) r)
) blob
`;

/** `?target=` for GET /seo/backlink-lists: a bare domain, or null (the tracked site). */
export function backlinkListParams(searchParams) {
  const target = normaliseDomain(searchParams.get('target') ?? '');
  return [DOMAIN_RE.test(target) ? target : null];
}

/** Spread into seo-server's READ_ROUTES: same TTL and cache-bust as the rest. */
export const AUTHORITY_READ_ROUTES = Object.freeze({
  '/seo/backlink-lists': { ttl: 60_000, sql: SEO_BACKLINK_LISTS_SQL, params: backlinkListParams },
  '/seo/prompts': { ttl: 60_000, sql: SEO_PROMPTS_SQL },
});
