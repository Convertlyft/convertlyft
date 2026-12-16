alter table seo_link_gap_pulls add column if not exists scores_kept boolean;
alter table seo_link_gaps add column if not exists spam_score numeric;
alter table seo_link_gaps add column if not exists site_rank numeric;

do $$
begin
  if exists (
    select 1 from pg_constraint
     where conname = 'seo_backlink_lists_pkey'
       and pg_get_constraintdef(oid) not like '%target%'
  ) then
    alter table seo_backlink_lists drop constraint seo_backlink_lists_pkey;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_backlink_lists_pkey') then
    alter table seo_backlink_lists add constraint seo_backlink_lists_pkey
      primary key (workspace_id, target, kind, taken_on);
  end if;
end $$;
