set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_proto_ro') then
    grant select on table public.seo_brief_versions to cvl_proto_ro;
    grant select on table public.seo_speed_items to cvl_proto_ro;
    grant usage on schema spider to cvl_proto_ro;
    grant select on table spider.runs to cvl_proto_ro;
  end if;
end $$;
