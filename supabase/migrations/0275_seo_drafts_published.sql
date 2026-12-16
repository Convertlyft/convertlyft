alter table seo_drafts add column if not exists body jsonb not null default '[]';
alter table seo_drafts add column if not exists faq jsonb not null default '[]';
alter table seo_drafts add column if not exists published_url text;
alter table seo_drafts add column if not exists published_at timestamptz;
alter table seo_briefs add column if not exists relevance jsonb;
