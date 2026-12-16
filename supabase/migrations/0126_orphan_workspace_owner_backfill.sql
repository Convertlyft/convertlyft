create or replace function backfill_orphan_workspace_owners(owner_email text)
returns integer
language plpgsql
as $$
declare
  owner_id uuid;
  touched integer := 0;
  promoted integer := 0;
begin
  select id into owner_id
  from auth.users
  where lower(email) = lower(owner_email)
  limit 1;

  if owner_id is null then
    return 0;
  end if;

  with orphaned as (
    select w.id
    from workspaces w
    where not exists (
      select 1
      from workspace_members m
      where m.workspace_id = w.id
        and m.user_id is not null
        and m.role = 'owner'
    )
  ),
  inserted as (
    insert into workspace_members (workspace_id, user_id, role, created_at)
    select o.id, owner_id, 'owner', now()
    from orphaned o
    on conflict (workspace_id, user_id) where user_id is not null do nothing
    returning 1
  )
  select count(*)::int into touched from inserted;

  update workspace_members m
     set role = 'owner'
   where m.user_id = owner_id
     and m.role <> 'owner'
     and not exists (
       select 1
       from workspace_members other
       where other.workspace_id = m.workspace_id
         and other.user_id is not null
         and other.role = 'owner'
     );
  get diagnostics promoted = row_count;

  return touched + promoted;
end;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function backfill_orphan_workspace_owners(text) from public, anon, authenticated;
  end if;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'auth' and table_name = 'users' and column_name = 'email'
  ) then
    perform backfill_orphan_workspace_owners('account-a35120@example.com');
  end if;
end $$;
