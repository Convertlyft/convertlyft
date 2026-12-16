create table if not exists mfa_recovery_codes (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  code_hash   text not null,
  created_at  timestamptz not null default now(),
  used_at     timestamptz
);

create unique index if not exists mfa_recovery_codes_user_hash_idx on mfa_recovery_codes (user_id, code_hash);

alter table mfa_recovery_codes enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table mfa_recovery_codes from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table mfa_recovery_codes from cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on table mfa_recovery_codes from cvl_dashboard;
  end if;
end $$;
