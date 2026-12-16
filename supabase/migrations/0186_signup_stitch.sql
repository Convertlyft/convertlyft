create table if not exists signup_attributions (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  provider         text not null,
  anonymous_id     text,
  first_touch      jsonb,
  pending_scan_id  text,
  claim_status     text,
  claim_task_id    text,
  cohort           text not null,
  signed_up_at     timestamptz not null default now()
);

create table if not exists internal_visitors (
  anonymous_id    text primary key,
  user_id         uuid not null,
  first_login_at  timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'signup_attributions_provider_check') then
    alter table signup_attributions add constraint signup_attributions_provider_check
      check (provider in ('google', 'github'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'signup_attributions_cohort_check') then
    alter table signup_attributions add constraint signup_attributions_cohort_check
      check (cohort in ('internal', 'external'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'signup_attributions_anonymous_id_check') then
    alter table signup_attributions add constraint signup_attributions_anonymous_id_check
      check (anonymous_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'internal_visitors_anonymous_id_check') then
    alter table internal_visitors add constraint internal_visitors_anonymous_id_check
      check (anonymous_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  end if;
end $$;

create or replace function public.is_internal_account(p_user_id uuid)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from corpus.internal_users u where u.user_id = p_user_id)
$$;

alter table signup_attributions enable row level security;
alter table internal_visitors enable row level security;
revoke all on function public.is_internal_account(uuid) from public;
do $$
begin
  revoke all on signup_attributions from anon, authenticated;
  revoke all on internal_visitors from anon, authenticated;
  revoke all on function public.is_internal_account(uuid) from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table signup_attributions is
  'One row per OAuth signup: the cvl_visitor cookie (= visitors.anonymous_id), the decoded cvl_ft, the pending free-scan id, the claim made in the callback and its follow-up crawl run id, and the cohort at write time (S34).';
comment on table internal_visitors is
  'Browsers (cvl_visitor = visitors.anonymous_id) that signed in as an internal account. Internal from their first such sign-in on (Q20).';
comment on function public.is_internal_account(uuid) is
  'Whether an account is on the committed internal list (corpus.internal_users, 0177). The only product read of the corpus schema (S34).';
