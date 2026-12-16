do $$
declare
  r text;
  offenders text;
begin
  if to_regprocedure('public.is_workspace_member(uuid)') is null then
    return;
  end if;
  revoke execute on function public.is_workspace_member(uuid) from public;
  foreach r in array array['anon', 'authenticated', 'service_role', 'cvl_shopify', 'pg_read_all_data', 'pg_write_all_data'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant execute on function public.is_workspace_member(uuid) to %I', r);
    end if;
  end loop;
  if has_function_privilege('public', 'public.is_workspace_member(uuid)', 'EXECUTE') then
    raise exception '0531: PUBLIC still holds EXECUTE on is_workspace_member(uuid) after the revoke; nothing was changed. Check who owns and who granted the function, and apply again.';
  end if;
  select string_agg(distinct ro.rolname, ', ' order by ro.rolname) into offenders
    from pg_roles ro
    cross join (select distinct c.oid from pg_policy p join pg_class c on c.oid = p.polrelid
                 where coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                       like '%is_workspace_member%') t
   where not ro.rolbypassrls and not ro.rolsuper
     and (has_table_privilege(ro.oid, t.oid, 'SELECT,INSERT,UPDATE,DELETE')
          or has_any_column_privilege(ro.oid, t.oid, 'SELECT,INSERT,UPDATE'))
     and not has_function_privilege(ro.oid, 'public.is_workspace_member(uuid)', 'EXECUTE');
  if offenders is not null then
    raise exception '0531: % would lose EXECUTE on is_workspace_member(uuid) while RLS evaluates it for them; nothing was changed. Add them to this migration''s list, or take their privilege on the policy tables away, and apply again.', offenders;
  end if;
end $$;
