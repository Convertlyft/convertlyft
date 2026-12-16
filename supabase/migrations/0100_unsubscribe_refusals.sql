create table if not exists unsubscribe_refusals (
  day     date        not null,
  reason  text        not null,
  method  text        not null,
  count   bigint      not null default 0,
  last_at timestamptz not null default now(),

  primary key (day, reason, method),
  constraint unsubscribe_refusals_reason_check check (reason in ('no_token', 'invalid')),
  constraint unsubscribe_refusals_method_check check (method in ('GET', 'POST'))
);

alter table unsubscribe_refusals enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on unsubscribe_refusals from anon, authenticated;
  end if;
end $$;
