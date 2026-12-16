set local lock_timeout = '3s';
set local statement_timeout = '60s';

do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.business_facts'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%kind <> ''service_price''%' and pg_get_constraintdef(oid) ilike '%not usable%'
              and conname <> 'business_facts_q96_decided'
  loop
    execute format('alter table public.business_facts drop constraint %I', c);
  end loop;
end $$;
alter table business_facts drop constraint if exists business_facts_q96_decided;
alter table business_facts add constraint business_facts_q96_decided
  check (kind <> 'service_price' or not usable or state in ('confirmed', 'overridden'));

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_facts'::regclass and conname = 'business_facts_ws_id') then
    alter table public.business_facts add constraint business_facts_ws_id unique (workspace_id, id);
  end if;
end $$;
alter table business_fact_overrides drop constraint if exists business_fact_overrides_fact_id_fkey;
alter table business_fact_overrides drop constraint if exists business_fact_overrides_ws_fact_fkey;
alter table business_fact_overrides add constraint business_fact_overrides_ws_fact_fkey
  foreign key (workspace_id, fact_id) references business_facts (workspace_id, id) on delete set null (fact_id);
create index if not exists business_fact_overrides_ws_fact on business_fact_overrides (workspace_id, fact_id, created_at desc);
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_fact_overrides'::regclass and conname = 'business_fact_overrides_ws_id') then
    alter table public.business_fact_overrides add constraint business_fact_overrides_ws_id unique (workspace_id, id);
  end if;
end $$;

create table if not exists business_fact_decisions (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references workspaces (id) on delete cascade,
  fact_id            uuid,
  added_id           uuid,
  override_id        uuid,
  answer             text not null check (answer in ('yes', 'no', 'edit', 'undo', 'add')),
  state_before       text not null check (state_before in ('found', 'confirmed', 'overridden', 'conflicting', 'stale', 'retired', 'hidden', 'added', 'removed')),
  state_after        text not null check (state_after in ('found', 'confirmed', 'overridden', 'conflicting', 'stale', 'retired', 'hidden', 'added', 'removed')),
  usable_before      boolean not null,
  held_reason_before text check (held_reason_before is null or length(held_reason_before) <= 600),
  decided_by         uuid references auth.users (id) on delete set null,
  decided_at         timestamptz not null default now(),
  constraint business_fact_decisions_ws_fact_fkey
    foreign key (workspace_id, fact_id) references business_facts (workspace_id, id) on delete cascade,
  constraint business_fact_decisions_ws_added_fkey
    foreign key (workspace_id, added_id) references business_fact_overrides (workspace_id, id) on delete cascade,
  constraint business_fact_decisions_ws_override_fkey
    foreign key (workspace_id, override_id) references business_fact_overrides (workspace_id, id) on delete cascade,
  constraint business_fact_decisions_one_subject check ((fact_id is null) <> (added_id is null)),
  constraint business_fact_decisions_added_value check (added_id is null or override_id is not null)
);
create index if not exists business_fact_decisions_ws_fact on business_fact_decisions (workspace_id, fact_id, decided_at desc);
create index if not exists business_fact_decisions_ws_added on business_fact_decisions (workspace_id, added_id, decided_at desc);
comment on table business_fact_decisions is
  'The owner''s Yes / No / Edit / Undo on a Business fact, one append-only row each; the card''s who and when (0559, CVL-750 S3).';
alter table business_fact_decisions enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.business_fact_decisions from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert on table public.business_fact_decisions to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id, decided_by), update (decided_by), delete on table public.business_fact_decisions to cvl_eraser;
  end if;
end $$;
