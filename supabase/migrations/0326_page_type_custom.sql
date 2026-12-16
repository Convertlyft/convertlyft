create table if not exists page_type_custom (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  name             text not null check (length(name) between 1 and 40 and name = btrim(name)),
  parent           text not null check (parent in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing',
                     'signup', 'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you',
                     'other')),
  created_by       uuid,
  created_kind     text not null default 'you' check (created_kind in ('you', 'teammate', 'app')),
  created_by_token uuid,
  created_label    text,
  created_at       timestamptz not null default now(),
  retired_at       timestamptz,
  retired_batch    uuid
);
create unique index if not exists page_type_custom_live on page_type_custom (workspace_id, lower(name)) where retired_at is null;
create index if not exists page_type_custom_ws on page_type_custom (workspace_id, created_at);

alter table page_types add column if not exists custom_type_id uuid references page_type_custom (id) on delete set null;
alter table page_type_rules add column if not exists custom_type_id uuid references page_type_custom (id) on delete set null;
alter table page_type_changes add column if not exists from_custom_type_id uuid;
alter table page_type_changes add column if not exists to_custom_type_id uuid;
create index if not exists page_types_ws_custom on page_types (workspace_id, custom_type_id) where custom_type_id is not null;

create or replace function page_type_custom_parent_check() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  p text;
  gone boolean;
begin
  if new.custom_type_id is null then
    return new;
  end if;
  select c.parent, c.retired_at is not null into p, gone
    from page_type_custom c where c.workspace_id = new.workspace_id and c.id = new.custom_type_id;
  if p is null or p is distinct from new.type then
    raise exception 'a page type of the owner''s must sit under its parent (% is not %)', new.type, coalesce(p, 'known')
      using errcode = 'check_violation';
  end if;
  if tg_table_name = 'page_types' then
    if to_jsonb(new)->>'status' is distinct from 'confirmed' then
      raise exception 'only a Confirmed page carries a page type of the owner''s' using errcode = 'check_violation';
    end if;
    if gone then
      raise exception 'that page type of the owner''s is retired' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

create or replace function page_type_custom_parent_fixed() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.parent is distinct from old.parent or new.workspace_id is distinct from old.workspace_id then
    raise exception 'a page type''s parent cannot change: retire it and add a new one' using errcode = 'check_violation';
  end if;
  return new;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'page_types_custom_parent_trg' and not tgisinternal) then
    create trigger page_types_custom_parent_trg
      before insert or update of type, status, custom_type_id on page_types
      for each row execute function page_type_custom_parent_check();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'page_type_rules_custom_parent_trg' and not tgisinternal) then
    create trigger page_type_rules_custom_parent_trg
      before insert or update of type, custom_type_id on page_type_rules
      for each row execute function page_type_custom_parent_check();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'page_type_custom_parent_fixed_trg' and not tgisinternal) then
    create trigger page_type_custom_parent_fixed_trg
      before update on page_type_custom for each row execute function page_type_custom_parent_fixed();
  end if;
end $$;

revoke execute on function page_type_custom_parent_check() from public;
revoke execute on function page_type_custom_parent_fixed() from public;

alter table page_type_custom enable row level security;

do $$
begin
  revoke all on page_type_custom from anon, authenticated;
  revoke execute on function page_type_custom_parent_check() from anon, authenticated;
  revoke execute on function page_type_custom_parent_fixed() from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on page_type_custom from cvl_dashboard;
    grant select, insert, update on page_type_custom to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on page_type_custom from cvl_cron;
    grant select on page_type_custom to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on page_type_custom from cvl_eraser;
    grant select (created_by, workspace_id), update (created_by), delete on page_type_custom to cvl_eraser;
  end if;
end $$;
