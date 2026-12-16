set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select (workspace_id, name, logo, primary_color, accent_color) on table public.seo_white_label to cvl_dashboard;
  end if;
end $$;
