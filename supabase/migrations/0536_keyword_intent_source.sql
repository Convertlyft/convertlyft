set local lock_timeout = '2s';
set local statement_timeout = '30s';

alter table public.seo_keyword_page_map add column if not exists intent_source text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_keyword_page_map_intent_source_check') then
    alter table public.seo_keyword_page_map add constraint seo_keyword_page_map_intent_source_check
      check (intent_source in ('results_page', 'provider')) not valid;
  end if;
end $$;
alter table public.seo_keyword_page_map validate constraint seo_keyword_page_map_intent_source_check;

comment on column public.seo_keyword_page_map.intent_source is
  'Where intent came from: results_page (read off the newest stored results page, 30 days; seo-serp-intent.mjs) or provider (the provider''s label, kept in seo_keyword_enrichment.intent). NULL: no intent from either.';
