create table if not exists scan_report_emails (
  id            uuid primary key default gen_random_uuid(),
  scan_id       text not null,
  email         text,
  email_hash    text not null,
  ip_hash       text not null,
  requested_at  timestamptz not null default now(),
  sent_at       timestamptz,
  provider_id   text,
  outcome       text,
  last_error    text,
  unique (scan_id, email_hash)
);

create index if not exists scan_report_emails_waiting
  on scan_report_emails (requested_at) where sent_at is null;
create index if not exists scan_report_emails_by_email
  on scan_report_emails (email_hash, requested_at);
create index if not exists scan_report_emails_by_ip
  on scan_report_emails (ip_hash, requested_at);

alter table scan_report_emails enable row level security;
do $$
begin
  revoke all on scan_report_emails from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select, update, delete on table public.scan_report_emails to cvl_local_ro;
  end if;
end $$;

comment on table scan_report_emails is
  'Free-scan "email me when it is ready" requests (SEO-1 S33). email is NULLed when sent; unsent rows are deleted when the scan fails or after 2 h; every row is deleted 24 h after it was requested.';
