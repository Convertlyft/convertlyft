create table if not exists digest_email_prefs (
  workspace_id    uuid not null references workspaces (id) on delete cascade,
  user_id         uuid not null,
  unsubscribed_at timestamptz,
  primary key (workspace_id, user_id)
);

create table if not exists digest_email_log (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  edition      text not null,
  period_end   date not null,
  recipient    text not null,
  status       text not null,
  error        text,
  attempted_at timestamptz not null,
  primary key (workspace_id, edition, period_end, recipient)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'digest_email_log_edition_check') then
    alter table digest_email_log add constraint digest_email_log_edition_check
      check (edition in ('daily', 'weekly'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'digest_email_log_status_check') then
    alter table digest_email_log add constraint digest_email_log_status_check
      check (status in ('sent', 'failed'));
  end if;
end $$;

create table if not exists change_markers (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  marked_at    timestamptz not null,
  note         text,
  source       text not null,
  created_at   timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'change_markers_source_check') then
    alter table change_markers add constraint change_markers_source_check
      check (source in ('button', 'release'));
  end if;
end $$;

create unique index if not exists idx_change_markers_release
  on change_markers (workspace_id, note) where source = 'release';

create index if not exists idx_change_markers_ws on change_markers (workspace_id, marked_at desc);

alter table digest_email_prefs enable row level security;
alter table digest_email_log   enable row level security;
alter table change_markers     enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'digest_email_prefs'
      and policyname = 'members read own digest email prefs'
  ) then
    create policy "members read own digest email prefs"
      on digest_email_prefs for select
      using (is_workspace_member(workspace_id));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'change_markers'
      and policyname = 'members read own change markers'
  ) then
    create policy "members read own change markers"
      on change_markers for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
