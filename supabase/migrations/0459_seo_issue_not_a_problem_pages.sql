set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists seo_issue_not_a_problem_pages (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  issue_id     text not null check (issue_id <> '' and length(issue_id) <= 128),
  page_url     text not null check (page_url <> '' and length(page_url) <= 2048),
  created_at   timestamptz not null default now(),
  primary key (workspace_id, issue_id, page_url)
);
comment on table seo_issue_not_a_problem_pages is
  'Site audit issues an owner marked not a problem for one page (0459); seo_issue_on_purpose (0333) is the whole-site mark.';
alter table seo_issue_not_a_problem_pages enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table seo_issue_not_a_problem_pages from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_issue_not_a_problem_pages to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_issue_not_a_problem_pages to cvl_eraser;
  end if;
end $$;
