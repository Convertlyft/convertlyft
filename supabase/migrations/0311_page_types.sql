create or replace function public.cvl_page_path_norm(p text) returns text
language plpgsql immutable strict parallel safe
set search_path = pg_catalog
as $$
declare
  rest text := p;
  done text := '';
  run text;
  pos int;
  decoded text;
begin
  loop
    run := substring(rest from '((?:%[0-9A-Fa-f]{2})+)');
    exit when run is null;
    pos := strpos(rest, run);
    done := done || left(rest, pos - 1);
    if strpos(run, '%00') > 0 then
      decoded := run;
    else
      begin
        decoded := convert_from(decode(replace(run, '%', ''), 'hex'), 'UTF8');
      exception when others then
        decoded := run;
      end;
    end if;
    done := done || decoded;
    rest := substr(rest, pos + length(run));
  end loop;
  done := translate(done || rest, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
  done := regexp_replace(done, '/+', '/', 'g');
  if left(done, 1) <> '/' then
    done := '/' || done;
  end if;
  done := regexp_replace(done, '/+$', '');
  return case when done = '' then '/' else done end;
end $$;

create or replace function public.cvl_page_path_key(p text) returns text
language plpgsql immutable strict parallel safe
set search_path = pg_catalog
as $$
declare
  rest text := regexp_replace(p, '^[a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]*', '');
  hash_at int := strpos(rest, '#');
  before_hash text := case when hash_at = 0 then rest else left(rest, hash_at - 1) end;
  frag text := case when hash_at = 0 then '' else substr(rest, hash_at + 1) end;
  path_key text := public.cvl_page_path_norm(split_part(before_hash, '?', 1));
begin
  if left(frag, 1) = '/' then
    return path_key || '#' || public.cvl_page_path_norm(split_part(frag, '?', 1));
  end if;
  return path_key;
end $$;

create table if not exists page_types (
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  path_key          text not null check (path_key <> '' and length(path_key) <= 1024),
  url               text,
  status            text not null check (status in ('confirmed', 'estimated', 'needs_you', 'not_sorted')),
  type              text check (type in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup',
                      'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'other')),
  candidates        text[] check (candidates is null or (cardinality(candidates) = 2 and candidates <@ array[
                      'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking',
                      'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'other'])),
  facts             jsonb not null default '{}'::jsonb,
  not_sorted_reason text check (not_sorted_reason in ('not_read_yet', 'not_reachable', 'no_content', 'seen_in_visits_only')),
  platform_certain  boolean not null default false,
  basis             text,
  rules_type        text,
  asked_type        text,
  fingerprint       text,
  set_by            text check (set_by in ('you', 'teammate', 'your_rule', 'app', 'system')),
  set_by_user       uuid,
  set_by_rule       uuid,
  set_by_token      uuid,
  set_by_label      text,
  run_id            text,
  confirmed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (workspace_id, path_key),
  check ((status in ('confirmed', 'estimated') and type is not null) or (status in ('needs_you', 'not_sorted') and type is null)),
  check ((status = 'needs_you') = (candidates is not null)),
  check ((status = 'not_sorted') = (not_sorted_reason is not null))
);
create index if not exists page_types_ws_status on page_types (workspace_id, status);
create index if not exists page_types_ws_type on page_types (workspace_id, type) where type is not null;

create table if not exists page_type_changes (
  id            bigint generated always as identity primary key,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  batch_id      uuid not null,
  path_key      text not null,
  from_status   text,
  from_type     text,
  to_status     text not null,
  to_type       text,
  set_by        text not null,
  set_by_user   uuid,
  set_by_rule   uuid,
  set_by_token  uuid,
  overruled_platform boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists page_type_changes_ws on page_type_changes (workspace_id, created_at desc);

create table if not exists page_type_runs (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  run_id        text not null,
  status        text not null check (status in ('queued', 'running', 'done', 'failed')),
  pages         int,
  asked         int,
  agreed        int,
  needs_you     int,
  cost_usd      numeric,
  lease_until   timestamptz,
  started_at    timestamptz default now(),
  finished_at   timestamptz,
  primary key (workspace_id, run_id)
);

create or replace function page_type_changes_append_only() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from workspaces where id = old.workspace_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and new.set_by_user is null
     and (to_jsonb(new) - 'set_by_user') = (to_jsonb(old) - 'set_by_user') then
    return new;
  end if;
  raise exception 'page_type_changes is append-only (attempted %)', tg_op using errcode = 'restrict_violation';
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'page_type_changes_append_only_trg' and not tgisinternal) then
    create trigger page_type_changes_append_only_trg
      before update or delete on page_type_changes for each row execute function page_type_changes_append_only();
  end if;
end $$;

revoke execute on function page_type_changes_append_only() from public;

alter table page_types enable row level security;
alter table page_type_changes enable row level security;
alter table page_type_runs enable row level security;

do $$
begin
  revoke all on page_types, page_type_changes, page_type_runs from anon, authenticated;
  revoke execute on function page_type_changes_append_only() from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on page_types, page_type_changes, page_type_runs from cvl_dashboard;
    grant select on page_types, page_type_runs to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on page_types, page_type_changes, page_type_runs from cvl_cron;
    grant select, insert, update, delete on page_types, page_type_runs to cvl_cron;
    grant select, insert on page_type_changes to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on page_types, page_type_changes, page_type_runs from cvl_eraser;
    grant select (set_by_user, workspace_id), update (set_by_user), delete on page_types to cvl_eraser;
    grant select (set_by_user, workspace_id), update (set_by_user), delete on page_type_changes to cvl_eraser;
    grant select (workspace_id), delete on page_type_runs to cvl_eraser;
  end if;
end $$;
