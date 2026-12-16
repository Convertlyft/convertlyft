create materialized view rollup_daily_events as
  select workspace_id,
         (received_at at time zone 'UTC')::date as day,
         event_key,
         count(*)::int                as events,
         count(distinct visitor_id)::int as visitors,
         count(distinct session_id)::int as sessions
  from events_v2
  where not is_internal
  group by 1, 2, 3;

create unique index idx_rollup_daily_events_pk
  on rollup_daily_events (workspace_id, day, event_key);

create materialized view rollup_daily_stage_visitors as
  select workspace_id,
         funnel_id,
         stage_id,
         (received_at at time zone 'UTC')::date as day,
         count(distinct visitor_id)::int as visitors
  from events_v2
  where stage_id is not null
    and not is_internal
  group by 1, 2, 3, 4;

create unique index idx_rollup_daily_stage_visitors_pk
  on rollup_daily_stage_visitors (workspace_id, funnel_id, stage_id, day);

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    perform cron.schedule(
      'rollups-refresh',
      '10 * * * *',
      'refresh materialized view concurrently rollup_daily_events; refresh materialized view concurrently rollup_daily_stage_visitors'
    );
  end if;
end $$;
