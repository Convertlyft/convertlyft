create table if not exists api_idempotency_keys (
  credential   text not null,
  route        text not null,
  key          text not null check (char_length(key) between 1 and 255),
  fingerprint  text not null,
  status       integer,
  content_type text,
  body         text,
  created_at   timestamptz not null default now(),
  primary key (credential, route, key)
);

create index if not exists api_idempotency_keys_created_at on api_idempotency_keys (credential, created_at);

alter table api_idempotency_keys enable row level security;
do $$
begin
  revoke all on api_idempotency_keys from anon, authenticated;
exception when undefined_object then
  null;
end $$;
