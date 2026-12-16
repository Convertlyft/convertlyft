// The AI visibility blob (GET /seo/ai), moved out of seo-sql.mjs (U10, SEO
// fix plan bug 12), which re-exports it and was at its 500-line ceiling.
// $1 = workspace uuid; one JSON blob row out; tested on the migrated schema
// (apps/web/tests/seo-ai-empty-check.test.ts, seo-ai-lookup.test.ts, seo-sql.test.ts).
//
// A CHECK WITH NO ANSWERS IS STILL A CHECK. "Every check so far" was built
// from answer rows, so a paid check that came back empty vanished from it:
// production's five checks all did. It is built from the pulls now, each with
// its own answer count, 0 included. No backtick may appear in a comment
// inside the SQL below: it would end the template literal.
//
// Wave 4 (B, 0229): the newest check also carries where it was asked, the
// rivals it was compared with and its stored figures (lookup), and each answer
// the AI search volume of its question and the brands it named. Bounded: one
// check's answers (at most 50 per answer source) and its bounded lookup.
// READ THROUGH to_jsonb SO THE ROUTE STANDS BEFORE 0229 IS APPLIED: a column
// that is not there yet reads as null (an older check) instead of failing the
// whole read. Only the newest pull and its answers go through it.
export const SEO_AI_SQL = `
with latest_pull as (
  select * from seo_ai_mention_pulls where workspace_id = $1
  order by taken_on desc, read_at desc limit 1)
select json_build_object(
  'latestPull', (
    select json_build_object('id', p.id, 'takenOn', p.taken_on, 'query', p.query, 'costUsd', p.cost_usd,
        'locationCode', (to_jsonb(p) ->> 'location_code')::int, 'languageCode', to_jsonb(p) ->> 'language_code',
        'rivals', to_jsonb(p) -> 'rivals', 'lookup', to_jsonb(p) -> 'lookup',
        -- CVL-446 #16d: a pull from the live read (asked the assistants), not the provider's tracked panel.
        'live', (p.raw_reply -> 'live' -> 'asked') is not null and (p.raw_reply -> 'live' ->> 'asked')::int > 0)
    from latest_pull p),
  -- The newest pull's rows. Provenance indexed: DataForSEO's tracked
  -- prompt panel — said as that, never "in ChatGPT". Most-asked questions first.
  'mentions', (
    select coalesce(json_agg(json_build_object(
        'platform', platform, 'question', question, 'mentioned', mentioned,
        'sources', sources, 'answerExcerpt', answer_excerpt,
        'aiSearchVolume', (to_jsonb(m) ->> 'ai_search_volume')::bigint, 'brands', to_jsonb(m) -> 'brands')
        order by (to_jsonb(m) ->> 'ai_search_volume')::bigint desc nulls last, question), '[]'::json)
    from seo_ai_mentions m
   where m.workspace_id = $1 and m.pull_id = (select id from latest_pull)),
  -- Mention rate by platform across ALL stored pulls.
  'byPlatform', (
    select coalesce(json_agg(json_build_object(
        'platform', platform, 'total', n, 'mentioned', m) order by platform), '[]'::json)
    from (
      select platform, count(*)::int n, count(*) filter (where mentioned)::int m
        from seo_ai_mentions where workspace_id = $1 group by 1) p),
  -- One point per PULL, empty ones included (U10). A single flip is one draw
  -- from a nondeterministic model — the UI shows history, never a trend.
  'history', (
    select coalesce(json_agg(json_build_object(
        'pullId', p.id, 'takenOn', p.taken_on, 'total', coalesce(a.n, 0), 'mentioned', coalesce(a.m, 0))
        order by p.taken_on, p.read_at, p.id), '[]'::json)
    from seo_ai_mention_pulls p
    left join (
      select pull_id, count(*)::int n, count(*) filter (where mentioned)::int m
        from seo_ai_mentions where workspace_id = $1 group by 1) a on a.pull_id = p.id
   where p.workspace_id = $1),
  -- CVL-446 #16c (0461): this UTC month's failed automatic reads, oldest first. seo-ai-retry.mjs says what they mean.
  'failedReads', (
    select coalesce(json_agg(to_char(a.attempted_on, 'YYYY-MM-DD') order by a.attempted_on, a.created_at), '[]'::json)
      from seo_ai_visibility_attempts a
     where a.workspace_id = $1 and a.attempted_on >= date_trunc('month', now() at time zone 'UTC')::date),
  -- R4: the site's own address, so a site never checked can be named.
  'siteUrl', (select site_url from workspaces where id = $1),
  -- Wave 4 (B): the site's own market, the country a new check defaults to.
  'market', (
    select json_build_object('domain', target_domain, 'locationCode', location_code, 'languageCode', language_code)
      from seo_rank_targets where workspace_id = $1
     order by is_primary desc, location_code, language_code, device limit 1)
) blob
`;
