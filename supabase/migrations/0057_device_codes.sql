create table if not exists device_codes (
  id               uuid primary key,
  device_code      text not null unique,
  user_code        text not null unique,
  client_id        text not null,
  requested_scopes text[] not null,
  status           text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  workspace_id     uuid references workspaces(id) on delete cascade,
  approved_by      uuid references auth.users(id) on delete cascade,
  granted_scopes   text[],
  redeemed_at      timestamptz,
  last_polled_at   timestamptz,
  interval_seconds integer not null default 5,
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now()
);

comment on column device_codes.device_code is
  'The polling client''s secret. Never shown to the human, never logged.';
comment on column device_codes.user_code is
  'Short, human-typeable, from an alphabet with no ambiguous glyphs (device-codes.ts USER_CODE_ALPHABET).';
comment on column device_codes.granted_scopes is
  'requested_scopes clamped to the approving human''s role at the moment of approval. Null until approved.';

create unique index if not exists device_codes_device_code_idx on device_codes (device_code);
create unique index if not exists device_codes_user_code_idx on device_codes (user_code);

alter table device_codes enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on device_codes from anon, authenticated;
  end if;
end $$;
