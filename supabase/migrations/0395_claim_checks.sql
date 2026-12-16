set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists claim_checks (
  id             bigint generated always as identity primary key,
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  line_id        uuid not null,
  surface        text not null check (surface in ('do_line', 'banner')),
  ref            text not null,
  worded         text,
  claim          text,
  kind           text check (kind is null or kind in ('numbers', 'comparisons', 'page_elements', 'prices_offers', 'missing_x')),
  label          text check (label is null or label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  confidence     numeric,
  shown          boolean not null,
  reason         text,
  floor          numeric,
  language       text,
  site_type      text,
  word_model     text,
  prompt_version text,
  jev_version    text,
  cost_usd       numeric not null default 0,
  checked_at     timestamptz not null default now()
);
create index if not exists claim_checks_ws_checked on claim_checks (workspace_id, checked_at desc);
create index if not exists claim_checks_kind_checked on claim_checks (kind, checked_at desc);
alter table claim_checks enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.claim_checks from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert on table public.claim_checks to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.claim_checks to cvl_eraser;
  end if;
end $$;
