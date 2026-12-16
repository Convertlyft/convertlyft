set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists scan_account_links (
  token_hash  text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  email       text check (email is null or (email <> '' and length(email) <= 320)),
  scan_id     text not null check (scan_id <> '' and length(scan_id) <= 128),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  failures    smallint not null default 0 check (failures >= 0),
  user_id     uuid
);

create index if not exists scan_account_links_expiry on scan_account_links (expires_at);

alter table scan_account_links enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table scan_account_links from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table public.scan_account_links from cvl_cron;
    grant select, insert, delete on table public.scan_account_links to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on table public.scan_account_links from cvl_eraser;
    grant select (email, user_id), delete on table public.scan_account_links to cvl_eraser;
  end if;
end $$;

comment on table scan_account_links is
  'CVL-567: single-use, 24 h links from the free scan email to a free account for that address (flag scan_email_account). email is cleared when the link is used; every row is deleted once it expires.';
