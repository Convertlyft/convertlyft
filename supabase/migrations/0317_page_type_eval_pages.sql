create table if not exists page_type_eval_pages (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  path_key      text not null check (path_key <> '' and length(path_key) <= 1024),
  url           text not null,
  site_type     text not null check (site_type in ('shop', 'service', 'saas', 'content', 'undecided')),
  lang          text not null check (lang in ('en', 'ar', 'other')),
  sampled_at    timestamptz not null default now(),
  sample_reason text not null,
  snapshot      jsonb not null,
  label_a       text check (label_a in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup',
                  'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'other')),
  label_b       text check (label_b in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup',
                  'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'other')),
  label_owner   text check (label_owner in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup',
                  'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'other')),
  settled_at    timestamptz,
  primary key (workspace_id, path_key)
);

alter table page_type_eval_pages enable row level security;

do $$
begin
  revoke all on page_type_eval_pages from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on page_type_eval_pages from cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on page_type_eval_pages from cvl_cron;
    grant select, insert, update on page_type_eval_pages to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on page_type_eval_pages from cvl_eraser;
    grant select (workspace_id), delete on page_type_eval_pages to cvl_eraser;
  end if;
end $$;
