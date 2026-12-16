set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table email_verifications
  add column if not exists anonymous_id text
    constraint email_verifications_anonymous_id_check check (anonymous_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  add column if not exists session_id uuid;
