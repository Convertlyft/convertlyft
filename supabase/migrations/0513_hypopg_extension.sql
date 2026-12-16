do $$
declare
  f record;
begin
  if not exists (select 1 from pg_available_extensions where name = 'hypopg') then
    return;
  end if;
  create extension if not exists hypopg with schema extensions;
  for f in
    select p.oid::regprocedure as sig
      from pg_depend d join pg_proc p on p.oid = d.objid
     where d.refobjid = (select oid from pg_extension where extname = 'hypopg') and d.deptype = 'e' and d.classid = 'pg_proc'::regclass
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

