do $$
declare
  p record;
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_stage_cover');
  if valid then
    return;
  end if;
  if exists (select 1 from public.events_v2 limit 1) then
    raise exception '0528: events_v2 has rows and idx_events_v2_stage_cover is %; build it by hand CONCURRENTLY inside 02-04 UTC (header runbook), never by a plain build on live partitions',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  create index if not exists idx_events_v2_stage_cover on only public.events_v2 using btree
    (workspace_id, funnel_id, stage_id, occurred_at) include (visitor_id, is_internal, received_at) where stage_id is not null;
  for p in select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = 'public.events_v2'::regclass loop
    if to_regclass('public.' || quote_ident(p.relname || '_stage_cover')) is null then
      execute format('create index %I on public.%I using btree (workspace_id, funnel_id, stage_id, occurred_at)
        include (visitor_id, is_internal, received_at) where stage_id is not null', p.relname || '_stage_cover', p.relname);
    end if;
    if not exists (select 1 from pg_inherits
                    where inhrelid = to_regclass('public.' || quote_ident(p.relname || '_stage_cover'))) then
      execute format('alter index public.idx_events_v2_stage_cover attach partition public.%I', p.relname || '_stage_cover');
    end if;
  end loop;
end $$;

do $$
declare
  p record;
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_stage_revenue');
  if valid then
    return;
  end if;
  if exists (select 1 from public.events_v2 limit 1) then
    raise exception '0528: events_v2 has rows and idx_events_v2_stage_revenue is %; build it by hand CONCURRENTLY inside 02-04 UTC (header runbook), never by a plain build on live partitions',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  create index if not exists idx_events_v2_stage_revenue on only public.events_v2 using btree
    (workspace_id, funnel_id, occurred_at) where stage_id is not null and jsonb_typeof(properties -> 'revenue') = 'number';
  for p in select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = 'public.events_v2'::regclass loop
    if to_regclass('public.' || quote_ident(p.relname || '_stage_revenue')) is null then
      execute format('create index %I on public.%I using btree (workspace_id, funnel_id, occurred_at)
        where stage_id is not null and jsonb_typeof(properties -> ''revenue'') = ''number''', p.relname || '_stage_revenue', p.relname);
    end if;
    if not exists (select 1 from pg_inherits
                    where inhrelid = to_regclass('public.' || quote_ident(p.relname || '_stage_revenue'))) then
      execute format('alter index public.idx_events_v2_stage_revenue attach partition public.%I', p.relname || '_stage_revenue');
    end if;
  end loop;
end $$;
