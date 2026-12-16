set local lock_timeout = '3s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (workspace_id, issue_id) on table public.seo_issue_on_purpose to cvl_cron;
    grant select (workspace_id, issue_id, page_url) on table public.seo_issue_not_a_problem_pages to cvl_cron;
  end if;
end $$;
