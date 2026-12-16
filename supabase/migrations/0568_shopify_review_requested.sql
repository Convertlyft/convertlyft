set local lock_timeout = '3s';

alter table public.shopify_shops add column if not exists review_requested_at timestamptz;
