do $$
declare
  want record;
  ok boolean;
  found boolean;
begin
  for want in
    select * from (values ('idx_replay_recordings_started', null::text),
                          ('idx_replay_recordings_unpacked_started', '(packed_at IS NULL)')) w(name, pred)
  loop
    select coalesce(bool_and(i.indisvalid and i.indisready and i.indrelid = 'public.replay_recordings'::regclass
        and not i.indisunique and am.amname = 'btree' and i.indnatts = 1
        and pg_get_indexdef(i.indexrelid, 1, true) = 'started_at' and i.indoption::text = '0' and i.indexprs is null
        and pg_get_expr(i.indpred, i.indrelid) is not distinct from want.pred), false),
      count(i.*) > 0
      into ok, found
    from (select to_regclass('public.' || want.name) r) x
    left join pg_index i on i.indexrelid = x.r
    left join pg_class c on c.oid = i.indexrelid left join pg_am am on am.oid = c.relam;
    if ok then
      continue;
    end if;
    if found then
      raise exception '0508: % exists but is not valid or not this shape; drop it concurrently and rebuild (header runbook)', want.name;
    end if;
    if exists (select 1 from public.replay_recordings limit 1) then
      raise exception '0508: replay_recordings has rows and % is missing; build it by hand inside 02-04 UTC (header runbook)', want.name;
    end if;
    if want.pred is null then
      create index if not exists idx_replay_recordings_started on public.replay_recordings using btree (started_at);
    else
      create index if not exists idx_replay_recordings_unpacked_started on public.replay_recordings using btree (started_at)
        where packed_at is null;
    end if;
  end loop;
end $$;
