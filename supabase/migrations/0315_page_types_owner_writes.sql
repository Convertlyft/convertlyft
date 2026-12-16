alter table page_type_changes add column if not exists from_row jsonb;
alter table page_type_changes add column if not exists undoes uuid;
create index if not exists page_type_changes_batch on page_type_changes (workspace_id, batch_id);
create index if not exists page_type_changes_undoes on page_type_changes (workspace_id, undoes) where undoes is not null;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, update on page_types to cvl_dashboard;
    grant select, insert on page_type_changes to cvl_dashboard;
  end if;
end $$;
