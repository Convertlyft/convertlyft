alter table workspaces add column if not exists funnel_template text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'workspaces_funnel_template_check'
  ) then
    alter table workspaces add constraint workspaces_funnel_template_check
      check (funnel_template is null or funnel_template in ('ecommerce', 'lead_gen'));
  end if;
end $$;
