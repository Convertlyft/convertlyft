set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_proto_ro') then
    grant select on table public.seo_brief_judgements to cvl_proto_ro;
  end if;
end $$;
