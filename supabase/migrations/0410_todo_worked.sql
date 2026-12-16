set lock_timeout = '3s';
set statement_timeout = '60s';

alter table todos add column if not exists worked jsonb;
