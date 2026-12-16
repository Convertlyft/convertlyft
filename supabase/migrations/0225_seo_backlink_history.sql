do $$
begin
  if exists (
    select 1 from pg_constraint
     where conname = 'seo_backlink_lists_kind_check'
       and pg_get_constraintdef(oid) not like '%history%'
  ) then
    alter table seo_backlink_lists drop constraint seo_backlink_lists_kind_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_backlink_lists_kind_check') then
    alter table seo_backlink_lists add constraint seo_backlink_lists_kind_check
      check (kind in ('domains', 'backlinks', 'pages', 'history'));
  end if;
end $$;
