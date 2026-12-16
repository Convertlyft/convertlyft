set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table public.issue_groups drop constraint if exists issue_groups_owner_source_check;
alter table public.issue_groups add constraint issue_groups_owner_source_check
  check (owner_source in ('rule', 'jev', 'owner', 'judged'));

grant select (owner, owner_source, owner_reason) on table public.issue_groups to cvl_admin;
grant update (owner, owner_source, owner_reason) on table public.issue_groups to cvl_admin;
