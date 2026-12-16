alter table workspaces add column if not exists timezone text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'workspaces_timezone_check'
  ) then
    alter table workspaces add constraint workspaces_timezone_check
      check (
        timezone is null
        or (
          length(timezone) between 2 and 64
          and timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]*$'
        )
      );
  end if;
end $$;

comment on column workspaces.timezone is
  'IANA zone this site reports in, captured from the browser at signup (D21). '
  'NULL means it was never captured — not that the site is in Asia/Dubai. '
  'Readers fall back to DEFAULT_TIMEZONE in packages/db/src/workspace-timezone.ts.';
