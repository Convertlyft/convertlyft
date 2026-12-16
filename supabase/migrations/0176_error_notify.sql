do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'issue_activity' and column_name = 'notified_at'
  ) then
    alter table issue_activity add column notified_at timestamptz;
    update issue_activity set notified_at = at;
  end if;
end $$;
alter table issue_activity add column if not exists notify_attempts integer not null default 0;
alter table issue_activity add column if not exists notify_claimed_at timestamptz;

create index if not exists idx_issue_activity_unnotified
  on issue_activity (workspace_id, at)
  where notified_at is null and kind = 'state' and actor = 'system';
