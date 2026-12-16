do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table
      public.seo_keyword_page_map, public.seo_keyword_enrichment, public.seo_competitor_scores,
      public.seo_flow_keyword_pool, public.seo_opportunities, public.seo_briefs, public.seo_drafts,
      public.seo_flow_runs, public.seo_serp_checks
    to cvl_dashboard;
  end if;
end $$;
