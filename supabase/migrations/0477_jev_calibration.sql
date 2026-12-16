set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table claim_checks add column if not exists facts jsonb;
alter table claim_checks add column if not exists playbook_version text;
alter table claim_checks add column if not exists facts_version text;

create table if not exists claim_calibration (
  id               bigint generated always as identity primary key,
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  claim_check_id   bigint not null references claim_checks (id) on delete cascade,
  variant          text,
  claim            text not null,
  facts            jsonb not null,
  kind             text not null check (kind in ('numbers', 'comparisons', 'page_elements', 'prices_offers', 'missing_x')),
  language         text,
  site_type        text,
  word_model       text,
  prompt_version   text,
  jev_version      text,
  playbook_version text,
  facts_version    text,
  jev_label       text check (jev_label is null or jev_label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  jev_confidence   numeric,
  known_label      text check (known_label is null or known_label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  checker_model    text,
  checker_label    text check (checker_label is null or checker_label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  code_label       text check (code_label is null or code_label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  label            text check (label is null or label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  label_source     text check (label_source is null or label_source in ('variant', 'agreement', 'human')),
  disputed         boolean not null default false,
  human_requested  boolean not null default false,
  human_label      text check (human_label is null or human_label in ('supported', 'contradicted', 'not_in_facts', 'unclear')),
  labelled_by      uuid,
  labelled_at      timestamptz,
  cost_usd         numeric not null default 0,
  created_at       timestamptz not null default now()
);
create unique index if not exists claim_calibration_item on claim_calibration (claim_check_id, coalesce(variant, ''));
create index if not exists claim_calibration_group on claim_calibration (kind, language, site_type, created_at desc);
create index if not exists claim_calibration_open on claim_calibration (created_at) where label is null or (human_requested and human_label is null);
alter table claim_calibration enable row level security;

create table if not exists jev_floors (
  id              bigint generated always as identity primary key,
  kind            text not null check (kind in ('numbers', 'comparisons', 'page_elements', 'prices_offers', 'missing_x')),
  language        text not null,
  site_type       text not null,
  jev_version     text not null,
  word_model      text not null,
  prompt_version  text not null,
  playbook_version text not null,
  facts_version   text not null,
  floor           numeric,
  shown           integer not null default 0,
  wrong           integer not null default 0,
  upper95         numeric,
  target          numeric not null,
  human_confirmed integer not null default 0,
  live            boolean not null default false,
  reason          text,
  calibrated_at   timestamptz not null default now()
);
create unique index if not exists jev_floors_group on jev_floors
  (kind, language, site_type, jev_version, word_model, prompt_version, playbook_version, facts_version);
alter table jev_floors enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.claim_calibration, public.jev_floors from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.claim_calibration to cvl_cron;
    grant select, insert, update on table public.jev_floors to cvl_cron;
    grant select on table public.claim_checks to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select on table public.claim_calibration, public.jev_floors to cvl_admin;
    grant update (human_label, label, label_source, labelled_by, labelled_at) on table public.claim_calibration to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.claim_calibration to cvl_eraser;
  end if;
end $$;
