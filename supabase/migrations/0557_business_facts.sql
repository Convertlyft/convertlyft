set local lock_timeout = '3s';
set local statement_timeout = '60s';

create table if not exists business_facts (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  kind          text not null check (kind in ('service_price', 'hours', 'location', 'contact', 'licence_claim', 'policy', 'language', 'payment_method')),
  subject       text not null check (subject <> '' and length(subject) <= 300),
  value         jsonb not null,
  quote         text not null check (quote <> '' and length(quote) <= 2000),
  page_url      text not null check (page_url <> '' and length(page_url) <= 2048),
  run_id        text,
  lang          text check (lang is null or length(lang) <= 35),
  state         text not null default 'found' check (state in ('found', 'confirmed', 'overridden', 'conflicting', 'stale', 'retired', 'hidden')),
  usable        boolean not null default false,
  held_reason   text check (held_reason is null or length(held_reason) <= 600),
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  check (not usable or held_reason is null),
  check (kind <> 'service_price' or not usable)
);
create unique index if not exists business_facts_one on business_facts (workspace_id, kind, md5(page_url), md5(subject), md5(quote));
create index if not exists business_facts_ws_kind_state on business_facts (workspace_id, kind, state);
comment on table business_facts is
  'The facts a crawl read on the site''s own pages, with their quote and page; a price is never usable until the owner confirms it (0557, CVL-750 S1, Q96).';
alter table business_facts enable row level security;

create table if not exists business_fact_overrides (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  fact_id      uuid references business_facts (id) on delete set null,
  kind         text not null check (kind in ('service_price', 'hours', 'location', 'contact', 'licence_claim', 'policy', 'language', 'payment_method')),
  subject      text not null check (subject <> '' and length(subject) <= 300),
  value        jsonb not null,
  note         text check (note is null or length(note) <= 1000),
  not_on_site  boolean not null default false,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists business_fact_overrides_ws on business_fact_overrides (workspace_id);
comment on table business_fact_overrides is
  'The owner''s own value for a Business fact, or an added fact; never written by a crawl (0557, CVL-750 S1).';
alter table business_fact_overrides enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.business_facts, public.business_fact_overrides from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.business_facts, public.business_fact_overrides to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.business_facts to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.business_facts to cvl_eraser;
    grant select (workspace_id, created_by), update (created_by), delete on table public.business_fact_overrides to cvl_eraser;
  end if;
end $$;
