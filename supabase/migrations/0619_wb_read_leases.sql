create table if not exists public.wb_read_leases (
  key         text primary key,
  holder      text not null,
  expires_at  timestamptz not null
);
alter table public.wb_read_leases enable row level security;

revoke all on table public.wb_read_leases from public;
do $$
declare r text;
begin
  for r in select distinct pg_get_userbyid(a.grantee) from pg_class c, aclexplode(c.relacl) a
            where c.oid = 'public.wb_read_leases'::regclass and a.grantee <> 0 and a.grantee <> c.relowner loop
    execute format('revoke all on table public.wb_read_leases from %I', r);
  end loop;
end $$;
