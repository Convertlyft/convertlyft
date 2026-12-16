create table if not exists home_tile_prefs (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null,
  tiles        text[] not null
               check (cardinality(tiles) = 3 and array_position(tiles, null) is null),
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

alter table home_tile_prefs enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'home_tile_prefs'
      and policyname = 'members read and write their own home tiles'
  ) then
    create policy "members read and write their own home tiles"
      on home_tile_prefs for all
      using (user_id = auth.uid() and is_workspace_member(workspace_id))
      with check (user_id = auth.uid() and is_workspace_member(workspace_id));
  end if;
end $$;

revoke all on table public.home_tile_prefs from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.home_tile_prefs from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.home_tile_prefs from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.home_tile_prefs to cvl_dashboard;
  end if;
end $$;
