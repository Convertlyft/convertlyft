create or replace function public.cvl_internal_session_marks_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.events_v2 e set is_internal = true
   where e.workspace_id = new.workspace_id and e.session_id = new.session_id and not e.is_internal;
  return null;
end $$;

drop trigger if exists sessions_internal_marks_events_trg on public.sessions;
create trigger sessions_internal_marks_events_trg after insert or update of is_internal on public.sessions
  for each row when (new.is_internal) execute function public.cvl_internal_session_marks_events();

do $$
declare
  who text;
begin
  revoke execute on function public.cvl_internal_session_marks_events() from public;
  foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_dashboard', 'cvl_cron', 'cvl_admin'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke execute on function public.cvl_internal_session_marks_events() from %I', who);
    end if;
  end loop;
end $$;

comment on function public.cvl_internal_session_marks_events() is
  'CVL-507 (0486): an internal session marks its events internal, in the session write''s transaction.';
