do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = 'seo_rank_targets'::regclass
       and contype = 'p'
       and array_length(conkey, 1) = 1
  ) then
    alter table seo_rank_targets drop constraint seo_rank_targets_pkey;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'seo_rank_targets'::regclass
       and contype = 'p'
  ) then
    alter table seo_rank_targets
      add constraint seo_rank_targets_pkey
      primary key (workspace_id, location_code, language_code, device);
  end if;
end $$;

comment on table seo_rank_targets is
  'What a site tracks, ONE ROW PER MARKET: (workspace_id, location_code, language_code, device). The keyword list and the depth belong to the market, so a keyword tracked in two countries is two rows and two rank series — never one averaged line. Written and read only by the service role.';
