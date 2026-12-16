set lock_timeout = '3s';
set statement_timeout = '30s';

alter table public.rollup_state add column if not exists held_since timestamptz;
