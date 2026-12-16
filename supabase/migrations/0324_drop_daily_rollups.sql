create or replace function admin_backfill_reporting()
returns table (hours_upserted bigint, detached_partitions integer, workspaces integer,
               events_lifetime bigint, events_from_rollup_day bigint, people bigint)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_cutoff  timestamptz;
  v_src     text := 'select workspace_id, received_at, session_id, visitor_id from public.events_v2';
  v_parts   integer := 0;
  v_rows    bigint;
  v_base    bigint;
  r         record;
begin
  perform pg_advisory_xact_lock(hashtext('cvl_admin_reporting'));
  insert into admin_reporting_state (id) values (1) on conflict (id) do nothing;
  v_cutoff := date_trunc('hour', (now() - interval '5 minutes') at time zone 'UTC') at time zone 'UTC';
  for r in
    select c.oid::regclass::text as rel
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and c.relname ~ '^events_v2_p' and not c.relispartition
       and n.nspname not in ('pg_catalog', 'information_schema', 'partman')
       and (select count(*) from pg_attribute a
             where a.attrelid = c.oid and not a.attisdropped
               and a.attname in ('workspace_id', 'received_at', 'session_id', 'visitor_id')) = 4
     order by 1
  loop
    v_src := v_src || ' union all select workspace_id, received_at, session_id, visitor_id from ' || r.rel;
    v_parts := v_parts + 1;
  end loop;
  v_rows := admin_hourly_upsert(v_src, '-infinity'::timestamptz, v_cutoff);

  with first_raw as (
    select workspace_id, min(hour) as h from admin_hourly group by workspace_id
  ), base as (
    select d.workspace_id, sum(d.n) as n
      from rollup_hour d
      left join first_raw f on f.workspace_id = d.workspace_id
     where d.grain = 'key'
       and (f.h is null or (d.hour at time zone 'UTC') < f.h)
     group by d.workspace_id
  )
  insert into admin_workspace_lifetime as l (workspace_id, events_base, events)
  select workspace_id, n, n from base where n > 0
  on conflict (workspace_id) do update set events_base = excluded.events_base;
  select coalesce(sum(events_base), 0) into v_base from admin_workspace_lifetime;

  perform admin_refresh_lifetime(null);
  update admin_workspace_lifetime set events = events_base
   where not exists (select 1 from admin_hourly h where h.workspace_id = admin_workspace_lifetime.workspace_id);
  update admin_platform_counters
     set value = (select coalesce(sum(events), 0) from admin_workspace_lifetime), updated_at = now()
   where metric = 'events';
  perform admin_sync_people();
  update admin_reporting_state
     set hourly_wm = coalesce(hourly_wm, v_cutoff), backfilled_at = now(),
         backfill_detail = jsonb_build_object('hours_upserted', v_rows, 'detached_partitions', v_parts,
                                              'events_from_rollup_day', v_base, 'cutoff', v_cutoff)
   where id = 1;
  return query
    select v_rows, v_parts, (select count(*)::integer from admin_workspace_lifetime),
           (select value from admin_platform_counters where metric = 'events'), v_base,
           (select value from admin_platform_counters where metric = 'signups');
end $$;

drop table if exists rollup_day;
drop table if exists rollup_session_day;
drop table if exists rollup_heat_day;
