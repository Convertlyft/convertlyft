alter table funnels add column if not exists kind   text not null default 'stage_model';
alter table funnels add column if not exists source text not null default 'seed';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'funnels_kind_check') then
    alter table funnels add constraint funnels_kind_check
      check (kind in ('stage_model', 'steps'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnels_source_check') then
    alter table funnels add constraint funnels_source_check
      check (source in ('seed', 'owner', 'suggested'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnels_name_length_check') then
    alter table funnels add constraint funnels_name_length_check
      check (char_length(name) between 1 and 80);
  end if;
end $$;

create unique index if not exists funnels_one_stage_model_per_workspace
  on funnels (workspace_id) where kind = 'stage_model';

create index if not exists funnels_workspace_created_idx
  on funnels (workspace_id, created_at);

create table if not exists funnel_steps (
  id            uuid primary key default gen_random_uuid(),
  funnel_id     uuid not null references funnels (id) on delete cascade,
  position      integer not null,
  event_key     text not null,
  path_contains text,
  created_at    timestamptz not null default now(),
  definition_updated_at timestamptz not null default now(),
  unique (funnel_id, position)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_position_check') then
    alter table funnel_steps add constraint funnel_steps_position_check
      check (position between 1 and 6 or position between -6 and -1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_event_key_check') then
    alter table funnel_steps add constraint funnel_steps_event_key_check
      check (event_key ~ '^[A-Za-z0-9_]{1,40}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_path_check') then
    alter table funnel_steps add constraint funnel_steps_path_check
      check (path_contains is null or char_length(path_contains) between 1 and 200);
  end if;
end $$;

create index if not exists funnel_steps_funnel_position_idx
  on funnel_steps (funnel_id, position);

alter table funnel_steps enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'funnel_steps'
      and policyname = 'members read own funnel steps'
  ) then
    create policy "members read own funnel steps" on funnel_steps for select
      using (exists (
        select 1 from funnels f
        where f.id = funnel_steps.funnel_id
          and is_workspace_member(f.workspace_id)
      ));
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on funnel_steps to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on funnel_steps from anon;
  end if;
end $$;
