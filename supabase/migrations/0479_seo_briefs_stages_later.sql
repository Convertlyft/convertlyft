set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table public.seo_opportunities add column if not exists later_until timestamptz;
alter table public.seo_opportunities add column if not exists later_at timestamptz;
alter table public.seo_briefs add column if not exists auto boolean not null default false;
