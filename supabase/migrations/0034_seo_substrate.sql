alter table sessions add column if not exists entry_click_id text;
alter table sessions add column if not exists entry_click_id_kind text;
alter table sessions add column if not exists is_internal boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sessions_entry_click_id_kind_check') then
    alter table sessions add constraint sessions_entry_click_id_kind_check
      check (entry_click_id_kind is null
             or entry_click_id_kind in ('gclid', 'fbclid', 'wbraid', 'gbraid', 'msclkid', 'ttclid'));
  end if;
end $$;

alter table workspaces add column if not exists data_floor date;
update workspaces set data_floor = date '2026-08-10' where data_floor is null;
alter table workspaces alter column data_floor set default ((now() at time zone 'utc')::date);
alter table workspaces alter column data_floor set not null;

create materialized view if not exists rollup_daily_paths as
  select workspace_id,
         (started_at at time zone 'UTC')::date as day,
         entry_path as path,
         coalesce(entry_channel, 'unknown') as channel,
         count(*)::int as sessions,
         coalesce(sum(engaged_ms), 0)::bigint as engaged_ms_total,
         count(*) filter (where converted)::int as conversions,
         count(*) filter (where crashed)::int as crashes
  from sessions
  where not is_internal
    and entry_path is not null
  group by 1, 2, 3, 4;

create unique index if not exists idx_rollup_daily_paths_pk
  on rollup_daily_paths (workspace_id, day, path, channel);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  execute 'revoke all on rollup_daily_paths from anon, authenticated';
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    perform cron.schedule(
      'rollups-refresh',
      '10 * * * *',
      'refresh materialized view concurrently rollup_daily_events; refresh materialized view concurrently rollup_daily_stage_visitors; refresh materialized view concurrently rollup_daily_paths'
    );
  end if;
end $$;
