create table if not exists stripe_events (
  event_id      text primary key check (length(event_id) between 1 and 255),
  event_type    text not null check (length(event_type) between 1 and 128),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  applied       text not null check (applied in ('plan', 'topup')),
  credits       bigint not null check (credits >= 0),
  received_at   timestamptz not null default now()
);

comment on table stripe_events is
  'One row per Stripe event that MOVED CREDITS, written in the same transaction as the '
  'credit_ledger rows it caused. The primary key is the idempotency guard: Stripe retries, and a '
  'retry conflicts and does nothing. Absent = no credits were posted for that event.';
comment on column stripe_events.credits is
  'Credits the ledger gained from this event. The ledger is still the balance — this is the '
  'processor-side receipt of why one of its rows exists.';

create index if not exists stripe_events_workspace_recent_idx
  on stripe_events (workspace_id, received_at desc);

create or replace function stripe_events_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from workspaces where id = old.workspace_id) then
      return old;
    end if;
    raise exception 'stripe_events is append-only: a delivery marker cannot be deleted'
      using errcode = 'restrict_violation';
  end if;
  raise exception 'stripe_events is append-only: a delivery marker cannot be changed'
    using errcode = 'restrict_violation';
end $$;

comment on function stripe_events_append_only() is
  'Refuses UPDATE and DELETE on stripe_events. The marker IS the guarantee that one payment was '
  'granted once; a removable marker would let a Stripe retry double-grant.';

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'stripe_events_append_only_trg' and not tgisinternal
  ) then
    create trigger stripe_events_append_only_trg
      before update or delete on stripe_events
      for each row execute function stripe_events_append_only();
  end if;
end $$;

alter table stripe_events enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table stripe_events from public, anon, authenticated;
  end if;
end $$;
