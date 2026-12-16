create table if not exists page_type_rules (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  kind             text not null check (kind in ('under', 'like')),
  pattern          text not null check (pattern <> '' and length(pattern) <= 1024),
  example_path     text check (example_path is null or length(example_path) <= 1024),
  type             text not null check (type in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing',
                     'signup', 'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you',
                     'other')),
  include_future   boolean not null default true,
  created_by       uuid,
  created_kind     text not null default 'you' check (created_kind in ('you', 'teammate', 'app')),
  created_by_token uuid,
  created_label    text,
  match_count      int not null default 0 check (match_count >= 0),
  applied_batch    uuid,
  removed_batch    uuid,
  created_at       timestamptz not null default now(),
  removed_at       timestamptz
);
create unique index if not exists page_type_rules_live on page_type_rules (workspace_id, kind, pattern) where removed_at is null;
create index if not exists page_type_rules_ws on page_type_rules (workspace_id, created_at desc);

create table if not exists page_type_rule_dismissals (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  kind          text not null check (kind in ('under', 'like')),
  pattern       text not null check (pattern <> '' and length(pattern) <= 1024),
  type          text not null,
  dismissed_at  timestamptz not null default now(),
  primary key (workspace_id, kind, pattern, type)
);

alter table page_types add column if not exists template_id text;
alter table page_types add column if not exists system_reading jsonb;
create index if not exists page_types_ws_rule on page_types (workspace_id, set_by_rule) where set_by_rule is not null;

alter table notifications drop constraint if exists notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('brief', 'crawl', 'rank', 'backlinks', 'broken_findings', 'funnel'));

alter table page_type_rules enable row level security;
alter table page_type_rule_dismissals enable row level security;

do $$
begin
  revoke all on page_type_rules, page_type_rule_dismissals from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on page_type_rules, page_type_rule_dismissals from cvl_dashboard;
    grant select, insert, update on page_type_rules to cvl_dashboard;
    grant select, insert on page_type_rule_dismissals to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on page_type_rules, page_type_rule_dismissals from cvl_cron;
    grant select, insert, update on page_type_rules, page_type_rule_dismissals to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on page_type_rules, page_type_rule_dismissals from cvl_eraser;
    grant select (created_by, workspace_id), update (created_by), delete on page_type_rules to cvl_eraser;
    grant select (workspace_id), delete on page_type_rule_dismissals to cvl_eraser;
  end if;
end $$;
