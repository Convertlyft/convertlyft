alter table page_types add column if not exists identity jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'page_types_identity_object') then
    alter table page_types add constraint page_types_identity_object
      check (identity is null or jsonb_typeof(identity) = 'object');
  end if;
end $$;
