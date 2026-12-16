create table if not exists connections (
  id                        uuid not null primary key default gen_random_uuid(),
  workspace_id              uuid not null references workspaces (id) on delete cascade,
  provider                  text not null,
  pipedream_account_id      text,
  environment               text not null,
  asset_ref                 text,
  asset_label               text,
  status                    text not null default 'disconnected',
  connected_at              timestamptz,
  last_ok_at                timestamptz,
  pending_delete_account_id text,
  revoke_requested_at       timestamptz,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  unique (workspace_id, provider, environment)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'connections_environment_check') then
    alter table connections add constraint connections_environment_check
      check (environment in ('development', 'production'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'connections_status_check') then
    alter table connections add constraint connections_status_check
      check (status in ('connected', 'needs_reauth', 'disconnected'));
  end if;
end $$;

create table if not exists connection_usage (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  provider     text not null,
  kind         text not null,
  ref          text not null,
  at           timestamptz not null default now(),
  unique (workspace_id, provider, kind, ref)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'connection_usage_kind_check') then
    alter table connection_usage add constraint connection_usage_kind_check
      check (kind in ('retrieval', 'run'));
  end if;
end $$;

alter table connections      enable row level security;
alter table connection_usage enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'connections'
      and policyname = 'members read own connections'
  ) then
    create policy "members read own connections"
      on connections for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'connection_usage'
      and policyname = 'members read own connection usage'
  ) then
    create policy "members read own connection usage"
      on connection_usage for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
