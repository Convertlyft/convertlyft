alter table workspaces add column if not exists swaps_paused_at timestamptz;

comment on column workspaces.swaps_paused_at is
  'Set = every swap on this site is off and nothing is baked into the tag. Null = each swap follows its own enabled flag. docs/DESIGN.md §10c.3.4.';

create table if not exists swaps (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,

  name         text not null,

  page_kind    text not null default 'any',
  page_value   text not null default '',

  element_selector text not null,

  change_kind  text not null,
  change_value text not null,

  audience_kind text not null default 'rule',

  audience     jsonb not null default '[]'::jsonb,

  enabled      boolean not null default true,

  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'swaps_page_kind_check') then
    alter table swaps add constraint swaps_page_kind_check
      check (page_kind in ('any', 'exact', 'prefix'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_change_kind_check') then
    alter table swaps add constraint swaps_change_kind_check
      check (change_kind in ('text', 'html', 'href', 'image', 'class'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_audience_kind_check') then
    alter table swaps add constraint swaps_audience_kind_check
      check (audience_kind in ('rule'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_audience_is_array_check') then
    alter table swaps add constraint swaps_audience_is_array_check
      check (jsonb_typeof(audience) = 'array');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_name_check') then
    alter table swaps add constraint swaps_name_check
      check (length(name) between 1 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_selector_check') then
    alter table swaps add constraint swaps_selector_check
      check (length(element_selector) between 1 and 300);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_change_value_check') then
    alter table swaps add constraint swaps_change_value_check
      check (length(change_value) <= 2000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swaps_page_value_check') then
    alter table swaps add constraint swaps_page_value_check
      check (page_kind = 'any' or length(page_value) between 1 and 300);
  end if;
end $$;

create index if not exists idx_swaps_ws_enabled
  on swaps (workspace_id, enabled, created_at);

alter table swaps enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on swaps from anon, authenticated;
  end if;
end $$;
