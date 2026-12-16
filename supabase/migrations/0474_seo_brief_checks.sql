set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table public.seo_drafts add column if not exists confirmed_at timestamptz;
alter table public.seo_drafts add column if not exists brief_read_at timestamptz;

create table if not exists seo_brief_checks (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  brief_id     uuid not null references seo_briefs (id) on delete cascade,
  check_id     text not null check (check_id <> '' and length(check_id) <= 400),
  run_id       text not null,
  passed       boolean not null,
  observed     text,
  checked_at   timestamptz not null default now(),
  primary key (brief_id, check_id)
);
create index if not exists seo_brief_checks_ws on seo_brief_checks (workspace_id);
comment on table seo_brief_checks is
  'What the latest crawl of a published brief page saw for each checklist item (0474, CVL-482 2.1).';
alter table seo_brief_checks enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.seo_brief_checks from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_brief_checks to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.seo_brief_checks to cvl_cron;
    grant update (status, published_url, published_at, published_via, updated_at, confirmed_at, brief_read_at)
      on table public.seo_drafts to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_brief_checks to cvl_eraser;
  end if;
end $$;
