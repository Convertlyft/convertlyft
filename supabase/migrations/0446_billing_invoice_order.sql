set lock_timeout = '3s';

alter table billing_accounts add column if not exists last_paid_invoice_created timestamptz;
alter table billing_accounts add column if not exists last_paid_invoice_id text;
alter table billing_accounts add column if not exists failed_invoice_created timestamptz;

comment on column billing_accounts.last_paid_invoice_created is
  'Stripe `created` of the newest paid subscription invoice (0446). A failure for an invoice created at or before it is stale.';
comment on column billing_accounts.last_paid_invoice_id is
  'Stripe id of that newest paid invoice (0446): a failure of the SAME invoice created in the same second is stale; another invoice tied on created arms.';
comment on column billing_accounts.failed_invoice_created is
  'Stripe `created` of the newest failed invoice in the current failure run (0446). A paid invoice older than it does not clear the run.';
