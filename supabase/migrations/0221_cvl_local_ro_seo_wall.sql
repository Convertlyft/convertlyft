do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    return;
  end if;

  grant insert on table public.events_v2 to cvl_local_ro;
  grant select, insert on table public.event_ids to cvl_local_ro;
  grant select (id, workspace_id, anonymous_id) on table public.visitors to cvl_local_ro;
  grant insert (id, workspace_id, anonymous_id, created_at) on table public.visitors to cvl_local_ro;
  grant select on table public.swap_experiments to cvl_local_ro;
  grant insert (id, workspace_id, name, status, goal_event_key, arms_split, unit, plan_doc)
    on table public.swap_experiments to cvl_local_ro;
  grant update (status, started_at, stopped_at, stop_reason, target_per_arm, updated_at)
    on table public.swap_experiments to cvl_local_ro;
  grant select (anonymous_id) on table public.internal_visitors to cvl_local_ro;
  grant select (user_id, workspace_id, anonymous_id, cohort, signed_up_at)
    on table public.signup_attributions to cvl_local_ro;
  grant select (workspace_id, applied, received_at) on table public.stripe_events to cvl_local_ro;
end $$;
