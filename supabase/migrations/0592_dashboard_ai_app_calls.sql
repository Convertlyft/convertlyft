create or replace function dashboard.ai_app_calls(p_workspace uuid, p_since timestamptz, p_limit integer)
returns table (at timestamptz, app text, tool text, outcome text)
language sql
stable
security definer
set search_path = ''
as $$
  select a.at,
         k.name,
         substr(a.operation, 12),
         coalesce(a.outcome, case when a.status >= 400 then 'refused' end)
    from public.api_audit a
    join public.api_tokens k on k.token_id = substr(a.credential, 5)
   where a.workspace_id = p_workspace
     and a.at >= p_since
     and a.surface = 'mcp'
     and a.credential like 'pat:%'
     and a.operation like 'tools/call cvl\_%'
     and k.workspace_id = p_workspace
     and k.ask_step_id is null
     and right(k.name, 16) = ' (connected app)'
   order by a.at desc
   limit least(greatest(p_limit, 1), 200)
$$;

revoke all on function dashboard.ai_app_calls(uuid, timestamptz, integer) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function dashboard.ai_app_calls(uuid, timestamptz, integer) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function dashboard.ai_app_calls(uuid, timestamptz, integer) from service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant usage on schema dashboard to cvl_dashboard;
    grant execute on function dashboard.ai_app_calls(uuid, timestamptz, integer) to cvl_dashboard;
  end if;
end $$;
