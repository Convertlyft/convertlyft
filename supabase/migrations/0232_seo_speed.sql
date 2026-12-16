create table if not exists seo_speed_results (
  workspace_id       uuid not null references workspaces (id) on delete cascade,
  url                text not null,
  strategy           text not null,
  measured_at        timestamptz,
  performance        smallint,
  accessibility      smallint,
  best_practices     smallint,
  seo                smallint,
  lcp_ms             integer,
  cls                numeric(7, 3),
  tbt_ms             integer,
  ttfb_ms            integer,
  fcp_ms             integer,
  lighthouse_version text,
  final_url          text,
  field_lcp_ms       integer,
  field_inp_ms       integer,
  field_cls          numeric(7, 3),
  field_reason       text,
  field_read_at      timestamptz,
  updated_at         timestamptz not null default now(),
  primary key (workspace_id, url, strategy)
);

create table if not exists seo_speed_batches (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  run_id         uuid references seo_audit_runs (id) on delete set null,
  pages          integer not null,
  basis          text not null default 'crawl',
  requested_by   uuid,
  requested_at   timestamptz not null default now(),
  status         text not null default 'queued',
  last_served_at timestamptz,
  finished_at    timestamptz
);

create table if not exists seo_speed_items (
  id           bigint generated always as identity primary key,
  batch_id     uuid not null references seo_speed_batches (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  position     integer not null,
  url          text not null,
  strategy     text not null,
  status       text not null default 'pending',
  attempts     integer not null default 0,
  picked_at    timestamptz,
  called_at    timestamptz,
  finished_at  timestamptz,
  reason       text
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_speed_results_strategy_check') then
    alter table seo_speed_results add constraint seo_speed_results_strategy_check
      check (strategy in ('mobile', 'desktop') and char_length(url) between 1 and 2048);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_speed_results_scores_check') then
    alter table seo_speed_results add constraint seo_speed_results_scores_check
      check ((performance is null or performance between 0 and 100)
         and (accessibility is null or accessibility between 0 and 100)
         and (best_practices is null or best_practices between 0 and 100)
         and (seo is null or seo between 0 and 100));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_speed_batches_check') then
    alter table seo_speed_batches add constraint seo_speed_batches_check
      check (pages between 1 and 100 and status in ('queued', 'done') and basis in ('visits', 'crawl'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_speed_items_check') then
    alter table seo_speed_items add constraint seo_speed_items_check
      check (strategy in ('mobile', 'desktop') and char_length(url) between 1 and 2048
         and status in ('pending', 'running', 'done', 'failed') and attempts between 0 and 10);
  end if;
end $$;

create unique index if not exists seo_speed_batches_one_open
  on seo_speed_batches (workspace_id) where status = 'queued';
create index if not exists seo_speed_batches_ws_requested
  on seo_speed_batches (workspace_id, requested_at desc);
create index if not exists seo_speed_items_open
  on seo_speed_items (batch_id, position) where status in ('pending', 'running');
create index if not exists seo_speed_items_called
  on seo_speed_items (workspace_id, called_at desc) where called_at is not null;
create index if not exists seo_speed_results_ws_measured
  on seo_speed_results (workspace_id, updated_at desc);

alter table seo_speed_results enable row level security;
alter table seo_speed_batches enable row level security;
alter table seo_speed_items enable row level security;
do $$
begin
  revoke all on seo_speed_results from anon, authenticated;
  revoke all on seo_speed_batches from anon, authenticated;
  revoke all on seo_speed_items from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    return;
  end if;
  revoke all on table public.seo_speed_results, public.seo_speed_batches, public.seo_speed_items from cvl_local_ro;
  grant select, insert, update on table public.seo_speed_results to cvl_local_ro;
  grant select on table public.seo_speed_batches to cvl_local_ro;
  grant update (status, last_served_at, finished_at) on table public.seo_speed_batches to cvl_local_ro;
  grant select on table public.seo_speed_items to cvl_local_ro;
  grant update (status, attempts, picked_at, called_at, finished_at, reason)
    on table public.seo_speed_items to cvl_local_ro;
  grant select (workspace_id, operation, at) on table public.api_audit to cvl_local_ro;
end $$;

comment on table seo_speed_results is
  'SEO speed (wave 4): the latest Google PageSpeed test per page and device, with Chrome field data (CrUX p75) where it exists. Read free; written by a press or the seo-speed queue.';
comment on table seo_speed_batches is
  'SEO speed (wave 4): one owner press of "Test the top N pages". At most one open batch per workspace.';
comment on table seo_speed_items is
  'SEO speed (wave 4): one queued test (page x device) of a batch, worked by the seo-speed cron. called_at feeds the shared hourly cap.';
