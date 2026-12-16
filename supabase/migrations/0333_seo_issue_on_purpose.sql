create table if not exists seo_issue_on_purpose (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  issue_id     text not null check (issue_id <> '' and length(issue_id) <= 128),
  created_at   timestamptz not null default now(),
  primary key (workspace_id, issue_id)
);
alter table seo_issue_on_purpose enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table seo_issue_on_purpose from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_issue_on_purpose to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_issue_on_purpose to cvl_eraser;
  end if;
end $$;

delete from seo_drafts
 where source_kind = 'fix' and coalesce(title, '') = '' and coalesce(meta, '') = '' and coalesce(h1, '') = ''
   and coalesce(body, '[]'::jsonb) = '[]'::jsonb and status = 'draft';
