alter table connections
  add column if not exists custody text not null default 'pipedream';

alter table connections
  add column if not exists account_ref text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'connections_custody_check') then
    alter table connections add constraint connections_custody_check
      check (custody in ('pipedream', 'native'));
  end if;
end $$;

update connections
   set account_ref = pipedream_account_id
 where account_ref is null
   and pipedream_account_id is not null;

create index if not exists idx_connections_account_ref
  on connections (provider, account_ref) where account_ref is not null;
