create or replace function fix_ledger_append_only() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'fix_ledger'
     and not exists (select 1 from workspaces where id = (to_jsonb(old) ->> 'workspace_id')::uuid) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'fix_ledger is append-only (attempted %)', tg_op;
end $$;

revoke all on function fix_ledger_append_only() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fix_ledger_append_only() from anon, authenticated;
  end if;
end $$;
