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
create index if not exists api_audit_credential_at_idx on api_audit (credential, at desc);

comment on column api_audit.credential is
  'Audit identity from Principal.credential — pat:<token_id> / sk:<workspace_id> / session:<user_id>. Never a credential value.';
comment on column api_audit.args_digest is
  'One-way digest of the request arguments. Never the argument values: a filter carries customer paths and campaign names.';
comment on column api_audit.workspace_id is
  'Nullable on purpose — a rejected read may never resolve a workspace, and that is the row this table most needs.';

alter table api_audit enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on api_audit from anon, authenticated;
  end if;
end $$;
