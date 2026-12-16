create or replace function seed_owner_memberships(owner_email text)
returns integer
language plpgsql
as $$
begin
  return backfill_orphan_workspace_owners(owner_email);
end;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function seed_owner_memberships(text) from public, anon, authenticated;
  end if;
end $$;
