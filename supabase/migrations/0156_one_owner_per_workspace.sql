create unique index if not exists workspace_members_one_owner
  on workspace_members (workspace_id)
  where role = 'owner' and removed_at is null and user_id is not null;
