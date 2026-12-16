set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table connections add column if not exists asset_permission text;
alter table connections add column if not exists asset_permission_ref text;
