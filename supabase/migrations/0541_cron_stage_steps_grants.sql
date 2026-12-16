set local lock_timeout = '3s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert (workspace_id, event_key, stage_id, rule), delete on table public.event_mappings to cvl_cron;
    grant update (funnel_template) on table public.workspaces to cvl_cron;
  end if;
end $$;
