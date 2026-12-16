set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table workspaces add column if not exists site_reviews_off boolean not null default false;
