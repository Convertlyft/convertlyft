set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists extra_visit_charges (
  account_id              uuid not null,
  month                   date not null check (month = date_trunc('month', month)::date),
  terms                   jsonb not null,
  terms_at                timestamptz not null default now(),
  status                  text not null default 'open' check (status in ('open', 'none', 'pending', 'invoiced')),
  reason                  text,
  visits                  integer check (visits >= 0),
  extra_visits            integer check (extra_visits >= 0),
  cents                   integer check (cents >= 0),
  line                    text,
  decided_at              timestamptz,
  stripe_invoice_id       text,
  stripe_invoice_item_id  text,
  invoiced_at             timestamptz,
  created_at              timestamptz not null default now(),
  primary key (account_id, month),
  check (status not in ('pending', 'invoiced') or (cents > 0 and line is not null and decided_at is not null)),
  check (status <> 'none' or (reason is not null and decided_at is not null))
);
create index if not exists extra_visit_charges_status_idx on extra_visit_charges (status, month) where status in ('open', 'pending');

alter table extra_visit_charges enable row level security;

do $$
begin
  revoke all on extra_visit_charges from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on extra_visit_charges from cvl_cron;
    grant select, insert, update (terms, terms_at, status, reason, visits, extra_visits, cents, line, decided_at,
                                  stripe_invoice_id, stripe_invoice_item_id, invoiced_at)
      on extra_visit_charges to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on extra_visit_charges from cvl_eraser;
    grant select (account_id) on extra_visit_charges to cvl_eraser;
  end if;
end $$;
