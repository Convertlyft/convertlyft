alter table seo_briefs add column if not exists started_at timestamptz;
alter table seo_briefs add column if not exists ready_at timestamptz;
