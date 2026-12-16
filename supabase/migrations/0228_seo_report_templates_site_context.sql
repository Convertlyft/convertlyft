create table if not exists seo_report_templates (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  name          text not null,
  sections      text[] not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_report_templates_name_check') then
    alter table seo_report_templates add constraint seo_report_templates_name_check
      check (char_length(name) between 1 and 80 and name = btrim(name));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_templates_sections_check') then
    alter table seo_report_templates add constraint seo_report_templates_sections_check
      check (cardinality(sections) between 1 and 3
             and sections <@ array['score', 'findings', 'not-assessed']::text[]);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_templates_ws_name_key') then
    alter table seo_report_templates add constraint seo_report_templates_ws_name_key unique (workspace_id, name);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_templates_id_ws_key') then
    alter table seo_report_templates add constraint seo_report_templates_id_ws_key unique (id, workspace_id);
  end if;
end $$;

alter table seo_report_shares add column if not exists sections text[];
alter table seo_report_shares add column if not exists template_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_sections_check') then
    alter table seo_report_shares add constraint seo_report_shares_sections_check
      check (sections is null or (cardinality(sections) between 1 and 3
             and sections <@ array['score', 'findings', 'not-assessed']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_template_fk') then
    alter table seo_report_shares add constraint seo_report_shares_template_fk
      foreign key (template_id, workspace_id) references seo_report_templates (id, workspace_id)
      on delete set null (template_id);
  end if;
end $$;

create index if not exists idx_seo_report_shares_template
  on seo_report_shares (template_id, workspace_id) where template_id is not null;

create table if not exists seo_site_context (
  workspace_id  uuid primary key references workspaces (id) on delete cascade,
  overview      text not null default '',
  market        text not null default '',
  goal          text not null default '',
  positioning   text not null default '',
  writing       text not null default '',
  rivals        text not null default '',
  updated_at    timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_site_context_length_check') then
    alter table seo_site_context add constraint seo_site_context_length_check
      check (char_length(overview) <= 2000 and char_length(market) <= 2000 and char_length(goal) <= 2000
             and char_length(positioning) <= 2000 and char_length(writing) <= 2000
             and char_length(rivals) <= 2000);
  end if;
end $$;

alter table seo_report_templates enable row level security;
alter table seo_site_context enable row level security;
do $$
begin
  revoke all on seo_report_templates from anon, authenticated;
  revoke all on seo_site_context from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_site_context to cvl_dashboard;
  end if;
end $$;

comment on table seo_report_templates is
  'SEO report templates (wave 3): a named subset of a shared report''s sections, per workspace. A link copies the sections when it is made.';
comment on table seo_site_context is
  'SEO site context (wave 3): what the owner wrote about the site. The SEO drafts read it for audience and tone, never as facts.';
