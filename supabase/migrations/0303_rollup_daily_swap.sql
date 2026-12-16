select set_config('lock_timeout', '5s', true);

do $$
declare
  v text;
begin
  foreach v in array array['rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths'] loop
    if exists (select 1 from pg_matviews where schemaname = 'public' and matviewname = v)
       and to_regclass('public.' || v || '_next') is null then
      raise exception '0303: % is still a materialized view but public.%_next does not exist (apply 0302 first); nothing was changed', v, v;
    end if;
  end loop;
end $$;

do $$
begin
  if to_regclass('cron.job') is not null then
    if exists (select 1 from cron.job where jobname = 'rollups-refresh') then
      perform cron.unschedule('rollups-refresh');
    end if;
  end if;
end $$;

do $$
declare
  v text;
begin
  foreach v in array array['rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths'] loop
    if exists (select 1 from pg_matviews where schemaname = 'public' and matviewname = v) then
      execute format('drop materialized view public.%I', v);
    end if;
    if to_regclass('public.' || v || '_next') is not null then
      execute format('alter table public.%I rename to %I', v || '_next', v);
    end if;
  end loop;
end $$;

alter index if exists rollup_daily_events_next_key rename to idx_rollup_daily_events_pk;
alter index if exists rollup_daily_stage_visitors_next_key rename to idx_rollup_daily_stage_visitors_pk;
alter index if exists rollup_daily_stage_visitors_next_day rename to idx_rollup_daily_stage_visitors_day;
alter index if exists rollup_daily_paths_next_key rename to idx_rollup_daily_paths_pk;

do $$
begin
  revoke all on rollup_daily_events, rollup_daily_stage_visitors, rollup_daily_paths from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_daily_events, rollup_daily_stage_visitors, rollup_daily_paths from cvl_dashboard;
    grant select on rollup_daily_events, rollup_daily_stage_visitors, rollup_daily_paths to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on rollup_daily_events, rollup_daily_stage_visitors, rollup_daily_paths from cvl_cron;
    grant select, insert, update, delete on rollup_daily_events, rollup_daily_stage_visitors, rollup_daily_paths to cvl_cron;
  end if;
end $$;
