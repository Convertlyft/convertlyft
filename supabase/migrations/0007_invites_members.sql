alter table workspace_members drop constraint workspace_members_pkey;
alter table workspace_members alter column user_id drop not null;
alter table workspace_members add column email text;

create unique index idx_workspace_members_user
  on workspace_members (workspace_id, user_id)
  where user_id is not null;

create unique index idx_workspace_members_email
  on workspace_members (workspace_id, email)
  where email is not null;

create table invites (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  email        text not null,
  token        uuid not null unique default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz
);

create unique index idx_invites_pending
  on invites (workspace_id, email)
  where accepted_at is null;
