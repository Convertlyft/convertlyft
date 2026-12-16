do $$
declare
  r text;
begin
  for r in select rolname from pg_roles
            where rolname not like 'pg\_%' and rolname not in ('anon', 'authenticated')
              and has_schema_privilege(oid, 'public', 'USAGE')
  loop
    execute format('grant usage on schema public to %I', r);
  end loop;
  revoke usage on schema public from public;
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke usage on schema public from %I', r);
    end if;
  end loop;
end $$;
