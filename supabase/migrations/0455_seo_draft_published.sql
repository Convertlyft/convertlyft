set lock_timeout = '2s';

alter table public.seo_opportunities add column if not exists dropped_at timestamptz;
alter table public.seo_briefs add column if not exists done_at timestamptz;
alter table public.seo_drafts add column if not exists published_via text;
alter table public.seo_drafts add column if not exists page_before jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_drafts_published_via_check' and conrelid = 'public.seo_drafts'::regclass) then
    alter table public.seo_drafts add constraint seo_drafts_published_via_check check (published_via in ('manual', 'crawl'));
  end if;
end $$;
