alter table event_ids add column claimed_at timestamptz not null default now();
create index idx_event_ids_claimed_brin on event_ids using brin (claimed_at);

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    perform cron.schedule(
      'ledger-prune',
      '30 3 * * 1',
      'delete from event_ids where claimed_at < now() - interval ''30 days'''
    );
  end if;
end $$;
