do $$
declare
  p record;
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_ws_stage');
  if valid then
    return;
  end if;
  if exists (select 1 from public.events_v2 limit 1) then
    raise exception '0517: events_v2 has rows and idx_events_v2_ws_stage is %; build it by hand CONCURRENTLY inside 02-04 UTC (header runbook), never by a plain build on live partitions',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  create index if not exists idx_events_v2_ws_stage on only public.events_v2 using btree (workspace_id, stage_id)
    where stage_id is not null;
  for p in select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = 'public.events_v2'::regclass loop
    if to_regclass('public.' || quote_ident(p.relname || '_ws_stage')) is null then
      execute format('create index %I on public.%I using btree (workspace_id, stage_id) where stage_id is not null',
        p.relname || '_ws_stage', p.relname);
    end if;
    if not exists (select 1 from pg_inherits where inhrelid = to_regclass('public.' || quote_ident(p.relname || '_ws_stage'))) then
      execute format('alter index public.idx_events_v2_ws_stage attach partition public.%I', p.relname || '_ws_stage');
    end if;
  end loop;
end $$;

do $$
declare
  p record;
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_ws_internal');
  if valid then
    return;
  end if;
  if exists (select 1 from public.events_v2 limit 1) then
    raise exception '0517: events_v2 has rows and idx_events_v2_ws_internal is %; build it by hand CONCURRENTLY inside 02-04 UTC (header runbook), never by a plain build on live partitions',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  create index if not exists idx_events_v2_ws_internal on only public.events_v2 using btree (workspace_id, session_id)
    where is_internal;
  for p in select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = 'public.events_v2'::regclass loop
    if to_regclass('public.' || quote_ident(p.relname || '_ws_internal')) is null then
      execute format('create index %I on public.%I using btree (workspace_id, session_id) where is_internal',
        p.relname || '_ws_internal', p.relname);
    end if;
    if not exists (select 1 from pg_inherits where inhrelid = to_regclass('public.' || quote_ident(p.relname || '_ws_internal'))) then
      execute format('alter index public.idx_events_v2_ws_internal attach partition public.%I', p.relname || '_ws_internal');
    end if;
  end loop;
end $$;

do $$
declare
  t record;
  ok boolean;
  found boolean;
begin
  for t in select * from (values
      ('idx_gsc_page_day_ws_day', 'public.gsc_page_day', 'CREATE INDEX idx_gsc_page_day_ws_day ON public.gsc_page_day USING btree (workspace_id, day) INCLUDE (search_type)'),
      ('idx_seo_gsc_query_day_ws_day', 'public.seo_gsc_query_day', 'CREATE INDEX idx_seo_gsc_query_day_ws_day ON public.seo_gsc_query_day USING btree (workspace_id, day)')
    ) v(name, tbl, def) loop
    select coalesce(bool_and(i.indisvalid and i.indisready and i.indrelid = t.tbl::regclass
        and pg_get_indexdef(i.indexrelid) = t.def), false), count(i.*) > 0
      into ok, found
      from (select to_regclass('public.' || t.name) r) x left join pg_index i on i.indexrelid = x.r;
    continue when ok;
    if found then
      raise exception '0517: % exists but is not valid or not this shape; drop it concurrently and rebuild (header runbook)', t.name;
    end if;
    execute format('select exists (select 1 from %s limit 1)', t.tbl) into found;
    if found then
      raise exception '0517: % has rows and % is missing; build it by hand CONCURRENTLY inside 02-04 UTC (header runbook)', t.tbl, t.name;
    end if;
  end loop;
  create index if not exists idx_gsc_page_day_ws_day on public.gsc_page_day using btree (workspace_id, day) include (search_type);
  create index if not exists idx_seo_gsc_query_day_ws_day on public.seo_gsc_query_day using btree (workspace_id, day);
end $$;
