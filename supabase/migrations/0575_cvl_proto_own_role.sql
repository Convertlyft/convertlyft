set local lock_timeout = '3s';

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_proto_own') then
    create role cvl_proto_own login nobypassrls connection limit 12;
  end if;
end $$;

alter role cvl_proto_own with login nobypassrls connection limit 12;
alter role cvl_proto_own set statement_timeout = '8s';
alter role cvl_proto_own set idle_in_transaction_session_timeout = '60s';

create schema if not exists proto_own;
revoke all on schema proto_own from public;

create table if not exists proto_own.fence (
  one           boolean primary key default true check (one),
  own_workspace uuid not null
);
alter table proto_own.fence enable row level security;
revoke all on table proto_own.fence from public;

create or replace function proto_own.fence_workspace() returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.own_workspace from proto_own.fence f
$$;

create or replace function proto_own.fence_account() returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.billing_account_id from public.workspaces w where w.id = (select f.own_workspace from proto_own.fence f)
$$;

revoke all on function proto_own.fence_workspace(), proto_own.fence_account() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table proto_own.fence from anon, authenticated';
    execute 'revoke all on function proto_own.fence_workspace(), proto_own.fence_account() from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on table proto_own.fence from service_role';
    execute 'revoke all on function proto_own.fence_workspace(), proto_own.fence_account() from service_role';
  end if;
end $$;

do $$
declare
  me constant oid := 'cvl_proto_own'::regrole;
  ro constant oid := to_regrole('cvl_proto_ro');
  eos constant oid := to_regclass('public.error_owner_signatures');
  site constant text := 'workspace_id = (select proto_own.fence_workspace())';
  writes constant text[] := array[
    'alert_rules', 'api_quota', 'api_tokens', 'change_markers', 'connections', 'crawl_jobs', 'destination_deliveries',
    'destinations', 'device_marks', 'digest_email_prefs', 'email_prefs', 'error_owner_predictions', 'event_mappings',
    'event_meanings', 'funnel_steps', 'funnels', 'insight_rule_stats', 'insights', 'invites', 'issue_activity',
    'issue_groups', 'notification_prefs', 'notifications', 'page_type_changes', 'page_type_custom', 'page_type_rules',
    'page_types', 'price_book_moves', 'reoffer_offered', 'screenshots', 'seo_ai_mention_pulls', 'seo_ai_mentions',
    'seo_audit_runs', 'seo_brief_checks', 'seo_briefs', 'seo_competitor_scores', 'seo_competitors', 'seo_drafts',
    'seo_issue_not_a_problem_pages', 'seo_issue_on_purpose', 'seo_keyword_month_adds', 'seo_keyword_page_map',
    'seo_opportunities', 'seo_rank_intents', 'seo_rank_keyword_meta', 'seo_rank_targets', 'seo_site_context',
    'seo_white_label', 'site_reviews', 'site_types', 'telegram_link_codes', 'telegram_links', 'todos', 'watch_trips',
    'workspace_members'
  ];
  r record;
  tbl text;
  fence text;
begin
  for r in select p.polname, p.polrelid::regclass as rel from pg_policy p where p.polroles = array[me] loop
    execute format('drop policy %I on %s', r.polname, r.rel);
  end loop;
  for r in
    select c.oid::regclass as rel, c.relkind from pg_class c
     where exists (select 1 from aclexplode(c.relacl) a where a.grantee = me)
        or exists (select 1 from pg_attribute x, aclexplode(x.attacl) a where x.attrelid = c.oid and a.grantee = me)
  loop
    execute format('revoke all on %s %s from cvl_proto_own', case when r.relkind = 'S' then 'sequence' else 'table' end, r.rel);
  end loop;
  for r in select p.oid::regprocedure as fn from pg_proc p, aclexplode(p.proacl) a where a.grantee = me loop
    execute format('revoke all on function %s from cvl_proto_own', r.fn);
  end loop;
  for r in select n.nspname from pg_namespace n, aclexplode(n.nspacl) a where a.grantee = me loop
    execute format('revoke all on schema %I from cvl_proto_own', r.nspname);
  end loop;

  grant usage on schema public, proto_own to cvl_proto_own;
  for r in select n.nspname from pg_namespace n, aclexplode(n.nspacl) a where a.grantee = ro and a.privilege_type = 'USAGE' loop
    execute format('grant usage on schema %I to cvl_proto_own', r.nspname);
  end loop;
  for r in
    select c.oid::regclass as rel, c.relkind,
           lower(coalesce((select o.option_value from pg_options_to_table(c.reloptions) o where o.option_name = 'security_invoker'), 'false')) as invoker
      from pg_class c, aclexplode(c.relacl) a
     where a.grantee = ro and a.privilege_type = 'SELECT' and c.relkind in ('r', 'p', 'v', 'm', 'f') and c.oid is distinct from eos
  loop
    if r.relkind in ('m', 'f') or (r.relkind = 'v' and r.invoker not in ('true', 'on', 'yes', '1')) then
      raise exception '0575: % reads past row-level security; cvl_proto_own would read it unfenced', r.rel;
    end if;
    execute format('grant select on table %s to cvl_proto_own', r.rel);
  end loop;
  for r in
    select c.oid::regclass as rel, string_agg(quote_ident(t.attname), ', ' order by t.attnum) as cols
      from pg_class c join pg_attribute t on t.attrelid = c.oid and not t.attisdropped, aclexplode(t.attacl) a
     where a.grantee = ro and a.privilege_type = 'SELECT' and c.oid is distinct from eos
       and not exists (select 1 from aclexplode(c.relacl) b where b.grantee = ro and b.privilege_type = 'SELECT')
     group by c.oid
  loop
    execute format('grant select (%s) on table %s to cvl_proto_own', r.cols, r.rel);
  end loop;
  for r in
    select p.oid::regprocedure as fn from pg_proc p, aclexplode(p.proacl) a
     where a.grantee = ro and a.privilege_type = 'EXECUTE' and p.provolatile in ('s', 'i')
  loop
    execute format('grant execute on function %s to cvl_proto_own', r.fn);
  end loop;
  grant execute on function proto_own.fence_workspace(), proto_own.fence_account() to cvl_proto_own;
  grant execute on function public.cvl_account_suspension(uuid), public.cvl_effective_plan(uuid, boolean),
    public.cvl_account_allowances(uuid) to cvl_proto_own;
  grant execute on function public.is_workspace_member(uuid) to cvl_proto_own;

  foreach tbl in array writes loop
    if to_regclass(format('public.%I', tbl)) is null then
      continue;
    end if;
    execute format('grant select, insert, update, delete on table public.%I to cvl_proto_own', tbl);
    for r in
      select d.objid::regclass as seq from pg_depend d join pg_class s on s.oid = d.objid and s.relkind = 'S'
       where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
         and d.refobjid = format('public.%I', tbl)::regclass and d.deptype in ('a', 'i')
    loop
      execute format('grant usage, select on sequence %s to cvl_proto_own', r.seq);
    end loop;
  end loop;
  grant select, update (auto_scale_cap_usd) on table public.billing_accounts to cvl_proto_own;
  grant select, update (funnel_template) on table public.workspaces to cvl_proto_own;

  for r in
    select c.oid::regclass as rel, c.relname, n.nspname, c.relrowsecurity as rls,
           exists (select 1 from pg_attribute t where t.attrelid = c.oid and t.attname = 'workspace_id' and not t.attisdropped) as has_ws
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and (exists (select 1 from aclexplode(c.relacl) a where a.grantee = me and a.privilege_type = 'SELECT')
            or exists (select 1 from pg_attribute t, aclexplode(t.attacl) a
                        where t.attrelid = c.oid and a.grantee = me and a.privilege_type = 'SELECT'))
     order by case when c.relkind = 'p' then (select coalesce(sum(k.reltuples), 0) from pg_inherits i
                                               join pg_class k on k.oid = i.inhrelid where i.inhparent = c.oid)
                   else c.reltuples end, c.oid
  loop
    if not r.rls and (r.has_ws or (r.nspname = 'public' and (r.relname = any (writes) or r.relname in ('billing_accounts', 'workspaces')))) then
      raise exception '0575: % has row-level security off; cvl_proto_own would reach it unfenced', r.rel;
    end if;
    execute format('create policy cvl_proto_own_read on %s for select to cvl_proto_own using (%s)',
                   r.rel, case when r.has_ws then site else 'true' end);
    if r.nspname <> 'public' then
      continue;
    elsif r.relname = any (writes) then
      fence := case r.relname
        when 'funnel_steps' then 'funnel_id in (select f.id from public.funnels f where f.' || site || ')'
        when 'price_book_moves' then 'billing_account_id = (select proto_own.fence_account())'
        when 'reoffer_offered' then 'billing_account_id = (select proto_own.fence_account())'
        when 'api_quota' then $f$scope = 'ws:' || (select proto_own.fence_workspace())::text$f$
        else site end;
      execute format('create policy cvl_proto_own_write on %s for all to cvl_proto_own using (%s) with check (%s)',
                     r.rel, fence, fence);
    elsif r.relname in ('billing_accounts', 'workspaces') then
      fence := case r.relname when 'workspaces' then 'id = (select proto_own.fence_workspace())'
                              else 'id = (select proto_own.fence_account())' end;
      execute format('create policy cvl_proto_own_write on %s for update to cvl_proto_own using (%s) with check (%s)',
                     r.rel, fence, fence);
    end if;
  end loop;

  for r in
    select p.polrelid::regclass as rel, d.refobjid::regprocedure as fn
      from pg_policy p join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refclassid = 'pg_proc'::regclass
     where (0::oid = any (p.polroles) or me = any (p.polroles)) and has_any_column_privilege(me, p.polrelid, 'SELECT')
       and not has_function_privilege(me, d.refobjid, 'EXECUTE')
  loop
    raise exception '0575: a policy on % calls %, which cvl_proto_own cannot execute', r.rel, r.fn;
  end loop;
end $$;

comment on role cvl_proto_own is
  'The local app''s write login (ops box) - 0575, CVL-846 S55. NOBYPASSRLS; every policy it passes is TO it alone and fenced to proto_own.fence''s one workspace. 8 s. Password set out of band.';
