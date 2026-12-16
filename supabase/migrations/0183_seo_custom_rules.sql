create table if not exists seo_custom_rules (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  purpose      text not null,
  name         text not null,
  kind         text not null,
  expression   text not null,
  source       text not null default 'raw',
  attribute    text,
  negate       boolean not null default false,
  created_at   timestamptz not null default now(),
  unique (workspace_id, purpose, name)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_custom_rules_purpose_check') then
    alter table seo_custom_rules add constraint seo_custom_rules_purpose_check
      check (purpose in ('extract', 'search'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_custom_rules_kind_check') then
    alter table seo_custom_rules add constraint seo_custom_rules_kind_check
      check (kind in ('css', 'xpath', 'regex'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_custom_rules_source_check') then
    alter table seo_custom_rules add constraint seo_custom_rules_source_check
      check (source in ('raw', 'rendered'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_custom_rules_lengths_check') then
    alter table seo_custom_rules add constraint seo_custom_rules_lengths_check
      check (char_length(name) between 1 and 64
         and char_length(expression) between 1 and 1000
         and (attribute is null or char_length(attribute) between 1 and 128));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_custom_rules_negate_check') then
    alter table seo_custom_rules add constraint seo_custom_rules_negate_check
      check (purpose = 'search' or not negate);
  end if;
end $$;

create index if not exists seo_custom_rules_workspace_idx
  on seo_custom_rules (workspace_id, purpose, created_at);

alter table seo_custom_rules enable row level security;
do $$
begin
  revoke all on seo_custom_rules from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_custom_rules is
  'S25. The owner''s custom extraction (purpose=extract) and search (purpose=search) rules for this '
  'workspace''s site, sent with every crawl started from the SEO room. Limits mirror the crawler''s door.';
