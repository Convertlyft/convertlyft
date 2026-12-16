-- CVL-515 S3a: the app database's half of loso.ts's dataset. READ-ONLY, one transaction, rolled back; run only in a
-- night window the Orchestrator assigns (heavy prod reads: 02:00–04:00Z; SET LOCAL only, never a session SET).
--   psql "$DATABASE_URL" -X -q -At -f scripts/error-families/errors.sql > errors.json
-- One JSON array: per workspace that has a finished crawl and an error group seen in the last 30 days, the crawl's run
-- id (seo_audit_runs.task_id, the crawler's run) and those groups as the one classifier stored them. No event rows, no
-- page URLs, no message beyond the group's stored title and culprit.
begin read only;
set local statement_timeout = '60s';
set local lock_timeout = '2s';
with sites as (
  select w.id as site,
         (select r.task_id from seo_audit_runs r
           where r.workspace_id = w.id and r.provider = 'spider' and r.status = 'done' and r.source <> 'list' and r.task_id is not null
           order by r.finished_at desc nulls last limit 1) as run_id
    from workspaces w
   where exists (select 1 from issue_groups g where g.workspace_id = w.id and g.last_seen > now() - interval '30 days')
)
select coalesce(json_agg(json_build_object(
         'site', s.site,
         'run_id', s.run_id,
         'errors', coalesce((select json_agg(json_build_object('fingerprint', g.fingerprint, 'kind', g.kind, 'owner', g.owner,
                                                               'title', g.title, 'culprit', g.culprit, 'events', g.event_count))
                               from issue_groups g
                              where g.workspace_id = s.site and g.last_seen > now() - interval '30 days'), '[]'::json)
       )), '[]'::json)
  from sites s
 where s.run_id is not null;
rollback;
