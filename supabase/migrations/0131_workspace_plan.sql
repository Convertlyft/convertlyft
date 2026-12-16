alter table workspaces add column if not exists plan text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'workspaces_plan_check'
  ) then
    alter table workspaces add constraint workspaces_plan_check
      check (plan is null or plan in ('free', 'starter', 'growth', 'business', 'agency'));
  end if;
end $$;

comment on column workspaces.plan is
  'Which tier this workspace is on (DESIGN.md 11.3). NULL means nobody has ever said — '
  'not that it is Free. Nothing reads NULL as a tier: planEntitlements(null) returns null '
  'and the monthly grant refuses with no_plan. Set it when a plan is actually sold.';
