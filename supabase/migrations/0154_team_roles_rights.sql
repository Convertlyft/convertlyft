alter table workspace_members drop constraint if exists workspace_members_role_check;
alter table workspace_members add constraint workspace_members_role_check
  check (role in ('owner', 'admin', 'member'));

alter table workspace_members add column if not exists removed_at timestamptz;

alter table workspace_members add column if not exists rights text[] not null default '{}';

alter table workspace_members drop constraint if exists workspace_members_rights_check;
alter table workspace_members add constraint workspace_members_rights_check
  check (rights <@ array['tasks', 'experiments', 'ai_spend', 'repo_write', 'connections',
                         'destinations', 'api_access', 'team', 'billing']::text[]);

alter table invites add column if not exists role text not null default 'member';
alter table invites add column if not exists rights text[] not null default '{}';
alter table invites add column if not exists invited_by uuid references auth.users (id) on delete set null;
alter table invites add column if not exists expires_at timestamptz not null default (now() + interval '7 days');
alter table invites add column if not exists revoked_at timestamptz;
alter table invites add column if not exists token_hash text;

alter table invites drop constraint if exists invites_role_check;
alter table invites add constraint invites_role_check check (role in ('admin', 'member'));

alter table invites drop constraint if exists invites_rights_check;
alter table invites add constraint invites_rights_check
  check (rights <@ array['tasks', 'experiments', 'ai_spend', 'repo_write', 'connections',
                         'destinations', 'api_access', 'team', 'billing']::text[]);
