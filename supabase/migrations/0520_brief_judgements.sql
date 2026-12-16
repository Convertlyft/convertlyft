create table if not exists public.seo_brief_judgements (
  id            bigint generated always as identity primary key,
  brief_id      uuid not null,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  build_id      uuid,
  keyword       text not null,
  kind          text not null,
  item          text not null check (length(item) between 1 and 500),
  predicted     text,
  confidence    numeric check (confidence is null or (confidence >= 0 and confidence <= 1)),
  acted         boolean not null default false,
  truth         text,
  truth_by      uuid,
  truth_at      timestamptz,
  language      text not null default 'en',
  site_type     text not null default 'unknown',
  versions      jsonb not null default '{}' check (jsonb_typeof(versions) = 'object'),
  cost_usd      numeric not null default 0,
  created_at    timestamptz not null default now(),
  constraint seo_brief_judgements_labels check (
       (kind = 'brief:blank' and (predicted is null or predicted in ('real_gap', 'false_blank'))
                             and (truth is null or truth in ('real_gap', 'false_blank')))
    or (kind = 'brief:fabrication' and (predicted is null or predicted in ('supported', 'unsupported'))
                                   and (truth is null or truth in ('supported', 'unsupported')))
    or (kind = 'brief:competitor' and (predicted is null or predicted in ('competitor', 'not_competitor'))
                                  and (truth is null or truth in ('competitor', 'not_competitor'))))
);
create index if not exists seo_brief_judgements_build on public.seo_brief_judgements (brief_id, build_id);
create unique index if not exists seo_brief_judgements_once on public.seo_brief_judgements
  (brief_id, coalesce(build_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, md5(item));
create index if not exists seo_brief_judgements_open on public.seo_brief_judgements (created_at desc) where truth is null;
create index if not exists seo_brief_judgements_ws on public.seo_brief_judgements (workspace_id);
comment on table public.seo_brief_judgements is
  'Jev''s closed-question verdicts on each written brief, graded by the owner; nothing acts until a kind is live in jev_floors (0520, CVL-626 B3).';
alter table public.seo_brief_judgements enable row level security;

alter table public.jev_floors drop constraint if exists jev_floors_kind_check;
alter table public.jev_floors add constraint jev_floors_kind_check check (kind in (
  'numbers', 'comparisons', 'page_elements', 'prices_offers', 'missing_x',
  'brief:blank', 'brief:fabrication', 'brief:competitor'));

do $$
begin
  revoke all on table public.seo_brief_judgements from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.seo_brief_judgements from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert on table public.seo_brief_judgements to cvl_cron;
    grant select (brief_id, build_id, kind, language, site_type, versions, predicted, confidence, truth)
      on table public.seo_brief_judgements to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select (id, brief_id, workspace_id, build_id, keyword, kind, item, predicted, confidence, acted, truth, truth_at, language, site_type, created_at)
      on table public.seo_brief_judgements to cvl_admin;
    grant update (truth, truth_by, truth_at) on table public.seo_brief_judgements to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_brief_judgements to cvl_eraser;
  end if;
end $$;
