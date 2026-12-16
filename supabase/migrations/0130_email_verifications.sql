create table if not exists email_verifications (
  token_hash  text primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  email       text not null,
  timezone    text,
  invite_token text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  consumed_at timestamptz
);

comment on column email_verifications.token_hash is
  'sha256 of the secret in the emailed link, hex. The plaintext is mailed once and is not recoverable from here.';
comment on column email_verifications.timezone is
  'IANA zone the browser reported at SIGNUP (D21), copied onto the workspace at provisioning. NULL = none reported.';
comment on column email_verifications.invite_token is
  'The invite LINK secret carried from signup so the seat can be claimed at verification. NULL = arrived without one.';

create index if not exists email_verifications_user_idx
  on email_verifications (user_id) where consumed_at is null;

alter table email_verifications enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table email_verifications from public, anon, authenticated;
  end if;
end $$;
