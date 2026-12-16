do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workspaces' and column_name = 'report_timezone'
  ) then
    alter table workspaces add column report_timezone text not null default 'UTC';
    update workspaces set report_timezone = 'Asia/Dubai';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'workspaces_report_timezone_check') then
    alter table workspaces add constraint workspaces_report_timezone_check
      check (length(report_timezone) between 2 and 64 and report_timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]*$');
  end if;
end $$;

comment on column workspaces.report_timezone is
  'The zone report days are counted in (K2). UTC for new sites; existing sites at 0323 kept Asia/Dubai. Changed only by the owner in Settings → Time & region (K3). Not the captured browser zone (timezone, 0129).';
