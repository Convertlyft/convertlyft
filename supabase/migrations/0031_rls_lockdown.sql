alter table invites                     enable row level security;
alter table funnel_public_tokens        enable row level security;
alter table event_mappings_dedup_backup enable row level security;

do $$
declare
  rel text;
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  foreach rel in array array[
    'invites', 'funnel_public_tokens', 'event_mappings_dedup_backup',
    'workspace_members', 'rollup_daily_events', 'rollup_daily_stage_visitors'
  ] loop
    execute format('revoke all on %I from anon, authenticated', rel);
  end loop;
  if to_regprocedure('seed_owner_memberships(text)') is not null then
    execute 'revoke execute on function seed_owner_memberships(text) from public, anon, authenticated';
  end if;
end $$;

do $$
declare
  part record;
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    return;
  end if;
  for part in
    select inhrelid::regclass::text as rel
    from pg_inherits
    where inhparent = 'events_v2'::regclass
  loop
    execute format('alter table %s enable row level security', part.rel);
    execute format('revoke all on %s from anon, authenticated', part.rel);
  end loop;
  if to_regclass('partman.template_public_events_v2') is not null then
    execute 'alter table partman.template_public_events_v2 enable row level security';
  end if;
end $$;

do $$
begin
  if to_regprocedure('is_workspace_member(uuid)') is not null then
    execute 'alter function is_workspace_member(uuid) set search_path = public, pg_temp';
  end if;
end $$;
