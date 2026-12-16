create table if not exists page_type_crawl_asks (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  path_key     text not null check (path_key <> '' and length(path_key) <= 1024),
  run_id       text not null,
  asked_at     timestamptz not null default now(),
  primary key (workspace_id, path_key)
);
create index if not exists page_type_crawl_asks_run on page_type_crawl_asks (workspace_id, run_id);

create or replace function public.cvl_site_crawl_access(ws uuid)
returns table (has_login boolean, custom_robots_txt text, url_rewrite jsonb)
language sql stable security definer set search_path = ''
as $$ select a.login_kind is not null, a.custom_robots_txt, a.url_rewrite
        from public.seo_site_access a where a.workspace_id = ws $$;

create or replace function public.cvl_record_job_list_crawl(ws uuid, task_id text)
returns void
language sql security definer set search_path = ''
as $$ insert into public.seo_audit_runs (workspace_id, task_id, status, cost_usd, provider, source)
      values (ws, task_id, 'posted', 0, 'spider', 'list') $$;

revoke execute on function public.cvl_site_crawl_access(uuid) from public;
revoke execute on function public.cvl_record_job_list_crawl(uuid, text) from public;

alter table page_type_crawl_asks enable row level security;

do $$
begin
  revoke all on page_type_crawl_asks from anon, authenticated;
  revoke execute on function public.cvl_site_crawl_access(uuid) from anon, authenticated;
  revoke execute on function public.cvl_record_job_list_crawl(uuid, text) from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on page_type_crawl_asks from cvl_dashboard;
    grant select on page_type_crawl_asks to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on page_type_crawl_asks from cvl_cron;
    grant select, insert, update on page_type_crawl_asks to cvl_cron;
    grant select (created_at) on crawl_jobs to cvl_cron;
    grant execute on function public.cvl_site_crawl_access(uuid) to cvl_cron;
    grant execute on function public.cvl_record_job_list_crawl(uuid, text) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    revoke all on page_type_crawl_asks from cvl_admin;
    grant select (workspace_id, run_id) on page_type_crawl_asks to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on page_type_crawl_asks from cvl_eraser;
    grant select (workspace_id), delete on page_type_crawl_asks to cvl_eraser;
  end if;
end $$;
