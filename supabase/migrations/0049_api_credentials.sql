create table if not exists api_tokens (
  id           uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  created_by   uuid not null references auth.users(id) on delete cascade,
  name         text not null,
  token_id     text not null unique,
  secret_hash  text not null,
  scopes       text[] not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_used_at timestamptz,
  revoked_at   timestamptz
);

comment on column api_tokens.secret_hash is
  'sha256 of the token secret, hex. The plaintext is shown once, in the 201 body of POST /api/tokens, and is not recoverable from here.';

create index if not exists api_tokens_workspace_idx
  on api_tokens (workspace_id) where revoked_at is null;

create table if not exists api_usage (
  credential   text not null,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  bucket       text not null check (bucket in ('minute', 'day')),
  bucket_start timestamptz not null,
  calls        integer not null default 0,
  primary key (credential, workspace_id, bucket, bucket_start)
);

comment on column api_usage.credential is
  'pat:<token_id> | sk:<workspace_id> | oauth:<client_id>:<sub>. Never a credential value.';

create table if not exists api_audit (
  id           uuid primary key,
  at           timestamptz not null default now(),
  credential   text not null,
  workspace_id uuid,
  surface      text not null check (surface in ('http', 'mcp')),
  operation    text not null,
  scope        text,
  args_digest  text,
  status       integer not null,
  duration_ms  integer not null
);

create index if not exists api_audit_workspace_at_idx on api_audit (workspace_id, at desc);

alter table api_tokens enable row level security;
alter table api_usage  enable row level security;
alter table api_audit  enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on api_tokens, api_usage, api_audit from anon, authenticated;
  end if;
end $$;
