do $$
declare
  p record;
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_ws_unstitched');
  if valid then
    return;
  end if;
  if exists (select 1 from public.events_v2 limit 1) then
    raise exception '0464: events_v2 has rows and idx_events_v2_ws_unstitched is %; build it by hand CONCURRENTLY inside 03-04 UTC (header runbook), never by a plain build on live partitions',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  create index if not exists idx_events_v2_ws_unstitched on only public.events_v2 using btree (workspace_id, received_at)
    where stage_id is not null and session_id is null;
  for p in select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = 'public.events_v2'::regclass loop
    if to_regclass('public.' || quote_ident(p.relname || '_ws_unstitched')) is null then
      execute format('create index %I on public.%I using btree (workspace_id, received_at)
        where stage_id is not null and session_id is null', p.relname || '_ws_unstitched', p.relname);
    end if;
    if not exists (select 1 from pg_inherits
                    where inhrelid = to_regclass('public.' || quote_ident(p.relname || '_ws_unstitched'))) then
      execute format('alter index public.idx_events_v2_ws_unstitched attach partition public.%I', p.relname || '_ws_unstitched');
    end if;
  end loop;
end $$;
