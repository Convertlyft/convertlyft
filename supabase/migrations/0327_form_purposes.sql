create table if not exists form_purposes (
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  fingerprint       text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  shared            boolean not null,
  action_host       text,
  self_action       boolean not null,
  method            text not null check (method in ('get', 'post')),
  inputs            text[] not null default '{}',
  cart_add          boolean not null default false,
  status            text not null check (status in ('confirmed', 'estimated', 'needs_you', 'not_sorted')),
  purpose           text check (purpose in ('newsletter', 'lead', 'contact', 'signup', 'login', 'checkout', 'search', 'other')),
  candidates        text[],
  facts             jsonb not null default '{}'::jsonb,
  not_sorted_reason text check (not_sorted_reason in ('not_read_yet')),
  rules_purpose     text,
  asked_purpose     text,
  asked_at          timestamptz,
  system_reading    jsonb,
  set_by            text not null default 'system' check (set_by in ('you', 'teammate', 'app', 'system')),
  set_by_user       uuid,
  set_by_token      uuid,
  set_by_label      text,
  undo_row          jsonb,
  undo_set_by_user  uuid,
  pages             int not null default 0,
  run_id            text,
  confirmed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (workspace_id, fingerprint),
  check ((status in ('confirmed', 'estimated') and purpose is not null) or (status in ('needs_you', 'not_sorted') and purpose is null)),
  check ((status = 'needs_you') = (candidates is not null)),
  check ((status = 'not_sorted') = (not_sorted_reason is not null))
);

create table if not exists form_purpose_pages (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  fingerprint   text not null,
  path_key      text not null check (path_key <> '' and length(path_key) <= 1024),
  primary key (workspace_id, path_key, fingerprint),
  foreign key (workspace_id, fingerprint) references form_purposes (workspace_id, fingerprint) on delete cascade
);
create index if not exists form_purpose_pages_form on form_purpose_pages (workspace_id, fingerprint);

alter table form_purposes enable row level security;
alter table form_purpose_pages enable row level security;

do $$
begin
  revoke all on form_purposes, form_purpose_pages from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on form_purposes, form_purpose_pages from cvl_dashboard;
    grant select, update on form_purposes to cvl_dashboard;
    grant select on form_purpose_pages to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on form_purposes, form_purpose_pages from cvl_cron;
    grant select, insert, update on form_purposes to cvl_cron;
    grant select, insert, delete on form_purpose_pages to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on form_purposes, form_purpose_pages from cvl_eraser;
    grant select (set_by_user, undo_set_by_user, workspace_id), update (set_by_user, undo_set_by_user), delete on form_purposes to cvl_eraser;
    grant select (workspace_id), delete on form_purpose_pages to cvl_eraser;
  end if;
end $$;
