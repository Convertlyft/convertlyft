set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table signup_attributions drop constraint if exists signup_attributions_provider_check;
alter table signup_attributions add constraint signup_attributions_provider_check
  check (provider in ('google', 'github', 'email'));

alter table billing_accounts
  add column if not exists affiliate_code text
    constraint billing_accounts_affiliate_code_check check (affiliate_code ~ '^[A-Za-z0-9_-]{1,64}$'),
  add column if not exists affiliate_code_at timestamptz;

alter table email_verifications
  add column if not exists promo_code text
    constraint email_verifications_promo_code_check check (promo_code ~ '^[A-Za-z0-9][A-Za-z0-9-]{2,38}[A-Za-z0-9]$'),
  add column if not exists affiliate_code text
    constraint email_verifications_affiliate_code_check check (affiliate_code ~ '^[A-Za-z0-9_-]{1,64}$');
