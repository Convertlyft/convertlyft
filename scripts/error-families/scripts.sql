-- CVL-515 S3a: the crawler database's half of loso.ts's dataset (the spider's own Postgres, schema spider). READ-ONLY,
-- one transaction, rolled back; run only in the night window the Orchestrator assigns, after errors.sql.
--   runs=$(node -e "console.log(JSON.parse(require('fs').readFileSync('errors.json','utf8')).map(r=>r.run_id).join(','))")
--   psql "$SPIDER_DATABASE_URL" -X -q -At -v runs="$runs" -f scripts/error-families/scripts.sql > scripts.json
-- One JSON array: per run, the distinct script URLs its stored pages list (pages.resources, type 'script'), from at most
-- its first 500 pages. Only script URLs: no page HTML, no other resource.
begin read only;
set local statement_timeout = '60s';
set local lock_timeout = '2s';
with runs as (
  select unnest(string_to_array(:'runs', ',')) as run_id
), pages as (
  select r.run_id, p.resources
    from runs r
    cross join lateral (select resources from spider.pages p where p.run_id = r.run_id and p.resources is not null
                         order by p.rowid limit 500) p
)
select coalesce(json_agg(json_build_object('run_id', x.run_id, 'scripts', x.scripts)), '[]'::json)
  from (select pg.run_id, json_agg(distinct e->>'url') filter (where e->>'type' = 'script' and e->>'url' is not null) as scripts
          from pages pg cross join lateral json_array_elements(case when left(pg.resources, 1) = '[' then pg.resources::json else '[]'::json end) e
         group by pg.run_id) x;
rollback;
