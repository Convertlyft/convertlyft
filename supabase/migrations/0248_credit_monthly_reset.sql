alter table public.credit_ledger drop constraint if exists credit_ledger_entry_type_check;
alter table public.credit_ledger
  add constraint credit_ledger_entry_type_check
  check (entry_type in ('grant', 'topup', 'spend', 'expire'));

alter table public.credit_ledger drop constraint if exists credit_ledger_sign_matches_type;
alter table public.credit_ledger
  add constraint credit_ledger_sign_matches_type
  check ((entry_type in ('spend', 'expire')) = (amount < 0));

create unique index if not exists credit_ledger_one_reset_per_period_idx
  on public.credit_ledger (billing_account_id, period) where entry_type = 'expire';
