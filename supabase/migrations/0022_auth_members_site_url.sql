alter table workspaces add column if not exists site_url text;

update workspaces set site_url = 'https://calmshop.example'
  where lower(name) = 'calmshop.example' and site_url is null;
update workspaces set site_url = 'https://northlaw.example'
  where lower(name) = 'northlaw.example' and site_url is null;
update workspaces set site_url = 'https://publiclaw.example'
  where lower(name) = 'publiclaw.example' and site_url is null;

create or replace function seed_owner_memberships(owner_email text)
returns integer
language plpgsql
as $$
declare
  owner_id uuid;
  inserted integer := 0;
begin
  select id into owner_id
  from auth.users
  where lower(email) = lower(owner_email)
  limit 1;

  if owner_id is null then
    return 0;
  end if;

  insert into workspace_members (workspace_id, user_id, role, created_at)
  select w.id, owner_id, 'owner', now()
  from workspaces w
  on conflict (workspace_id, user_id) where user_id is not null do nothing;

  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'auth' and table_name = 'users' and column_name = 'email'
  ) then
    perform seed_owner_memberships('account-a35120@example.com');
  end if;
end $$;
