alter table seo_domain_overviews add column if not exists scope text not null default 'domain';
alter table seo_domain_overviews add column if not exists path  text not null default '';
alter table seo_domain_overviews add column if not exists depth integer not null default 100;

do $$
begin
  alter table seo_domain_overviews
    add constraint seo_domain_overviews_scope_check check (scope in ('domain', 'host', 'path'));
exception when duplicate_object then
  null;
end $$;

do $$
begin
  alter table seo_domain_overviews
    add constraint seo_domain_overviews_depth_check check (depth in (100, 500, 1000));
exception when duplicate_object then
  null;
end $$;

comment on column seo_domain_overviews.scope is
  'domain = the domain and its subdomains; host = only this host; path = one path and the pages under it (wave 4, D).';
