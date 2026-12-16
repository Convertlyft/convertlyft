alter table public.heatmap_site_day add column if not exists rate_before real check (rate_before >= 0 and rate_before <= 1);
alter table public.heatmap_site_day add column if not exists switched_at timestamptz;
