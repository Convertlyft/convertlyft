create table if not exists credit_ledger (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  entry_type     text not null check (entry_type in ('grant', 'topup', 'spend')),
  amount         bigint not null check (amount <> 0),
  action         text not null check (length(action) between 1 and 64),
  actor_user_id  uuid,
  period         text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  balance_after  bigint not null,
  created_at     timestamptz not null default now(),
  constraint credit_ledger_sign_matches_type check ((entry_type = 'spend') = (amount < 0))
);

comment on table credit_ledger is
  'Append-only credit receipts (DESIGN.md 9, D4). The balance is sum(amount) — there is no '
  'counter column and there must never be one. Rows cannot be updated or deleted; a workspace '
  'deletion cascades and is the only permitted removal.';
comment on column credit_ledger.balance_after is
  'The balance this row left behind. A RECEIPT, computed inside the INSERT from sum(amount) and '
  'never revisable — not a counter the balance is read from. Readers sum the rows.';
comment on column credit_ledger.actor_user_id is
  'The account that caused it. NULL = the platform (the monthly grant). Deliberately no foreign '
  'key: a receipt must survive the account being removed, and must not block its removal.';
comment on column credit_ledger.period is
  'Billing month YYYY-MM in the WORKSPACE''S own zone (D21 / 0129). Carries the grant''s '
  'once-a-month guarantee and the auto top-up cap''s "dollars bought this month".';

create index if not exists credit_ledger_workspace_recent_idx
  on credit_ledger (workspace_id, created_at desc, id desc);

create index if not exists credit_ledger_workspace_period_idx
  on credit_ledger (workspace_id, period);

create unique index if not exists credit_ledger_one_grant_per_period_idx
  on credit_ledger (workspace_id, period) where entry_type = 'grant';

create or replace function credit_ledger_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from workspaces where id = old.workspace_id) then
      return old;
    end if;
    raise exception 'credit_ledger is append-only: a posted receipt cannot be deleted'
      using errcode = 'restrict_violation';
  end if;
  raise exception 'credit_ledger is append-only: a posted receipt cannot be changed'
    using errcode = 'restrict_violation';
end $$;

comment on function credit_ledger_append_only() is
  'Refuses UPDATE and DELETE on credit_ledger (DESIGN.md 11.2 — "a ledger that can only be added '
  'to"). A cascade from a deleted workspace is allowed: the parent row is already gone when the '
  'child trigger fires, which is how the two cases are told apart.';

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'credit_ledger_append_only_trg' and not tgisinternal
  ) then
    create trigger credit_ledger_append_only_trg
      before update or delete on credit_ledger
      for each row execute function credit_ledger_append_only();
  end if;
end $$;

alter table credit_ledger enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table credit_ledger from public, anon, authenticated;
  end if;
end $$;

alter table workspaces add column if not exists credit_topup_monthly_cap_usd numeric(10, 2);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'workspaces_credit_topup_cap_check'
  ) then
    alter table workspaces add constraint workspaces_credit_topup_cap_check
      check (credit_topup_monthly_cap_usd is null or credit_topup_monthly_cap_usd > 0);
  end if;
end $$;

comment on column workspaces.credit_topup_monthly_cap_usd is
  'Monthly ceiling on automatic credit top-ups, in dollars (DESIGN.md 9). NULL = auto top-up is '
  'off — a cap the owner has not set is a top-up they have not asked for, so nothing can be '
  'charged by omission. Stripe is a placeholder (D2): nothing charges a card today.';
