do $$
declare
  ok boolean;
  found boolean;
begin
  select coalesce(bool_and(i.indisvalid and i.indisready and i.indrelid = 'public.sessions'::regclass and not i.indisunique
      and am.amname = 'btree' and i.indnatts = 2
      and pg_get_indexdef(i.indexrelid, 1, true) = 'workspace_id' and pg_get_indexdef(i.indexrelid, 2, true) = 'started_at'
      and i.indoption::text = '0 0' and i.indexprs is null
      and pg_get_expr(i.indpred, i.indrelid) = '((entry_channel_detail = ''organic_search''::text) AND (entry_platform = ''google''::text))'), false),
    count(i.*) > 0
    into ok, found
  from (select to_regclass('public.idx_sessions_google_organic') r) x
  left join pg_index i on i.indexrelid = x.r
  left join pg_class c on c.oid = i.indexrelid left join pg_am am on am.oid = c.relam;
  if ok then
    return;
  end if;
  if found then
    raise exception '0593: idx_sessions_google_organic exists but is not valid or not this shape; drop it concurrently and rebuild (header runbook)';
  end if;
  if exists (select 1 from public.sessions limit 1) then
    raise exception '0593: sessions has rows and idx_sessions_google_organic is missing; build it by hand (header runbook)';
  end if;
  create index if not exists idx_sessions_google_organic on public.sessions using btree
    (workspace_id, started_at) where entry_channel_detail = 'organic_search' and entry_platform = 'google';
end $$;
