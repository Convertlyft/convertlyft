set lock_timeout = '3s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert (workspace_id, name, kind, source, default_for), update (default_for) on table public.funnels to cvl_cron;
    grant insert (funnel_id, position, event_key, path_contains, method, page_type, or_event_keys), delete
      on table public.funnel_steps to cvl_cron;
    grant select (id, workspace_id, first_touch) on table public.visitors to cvl_cron;
  end if;
end $$;
