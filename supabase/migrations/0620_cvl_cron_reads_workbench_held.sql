set lock_timeout = '3s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron')
     and to_regclass('operator.workbench_edit_active') is not null then
    grant usage on schema operator to cvl_cron;
    grant select on table operator.workbench_edit_active to cvl_cron;
    grant select (id, kind, undone_at) on table operator.workbench_edits to cvl_cron;
    grant select (edit_id, workspace_id, session_id) on table operator.workbench_edit_rows to cvl_cron;
    drop policy if exists workbench_edits_cron on operator.workbench_edits;
    create policy workbench_edits_cron on operator.workbench_edits for select to cvl_cron using (true);
    drop policy if exists workbench_edit_rows_cron on operator.workbench_edit_rows;
    create policy workbench_edit_rows_cron on operator.workbench_edit_rows for select to cvl_cron using (true);
  end if;
end $$;

reset lock_timeout;
