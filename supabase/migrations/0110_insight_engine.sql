create table if not exists insight_runs (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  run_kind       text not null default 'weekly',
  window_from    date not null,
  window_to      date not null,
  rules_version  text not null,
  calibration    jsonb not null default '{}'::jsonb,
  issued         integer not null default 0,
  suppressed     integer not null default 0,
  verified       integer not null default 0,
  computed_at    timestamptz not null default now(),
  unique (workspace_id, run_kind, window_from, window_to)
);

create index if not exists idx_insight_runs_ws on insight_runs (workspace_id, computed_at desc);

create table if not exists insights (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references workspaces (id) on delete cascade,
  run_id          uuid references insight_runs (id) on delete set null,
  rule_id         text not null,
  stable_key      text not null,
  subject_kind    text not null,
  subject         text not null,
  surface         text not null,
  severity        text not null,
  title           text not null,
  body            text not null,
  fix             text,
  evidence        jsonb not null default '[]'::jsonb,
  metric_name     text,
  metric_value    numeric,
  denominator     numeric,
  rate            numeric,
  confidence      numeric not null default 0,
  impact_sessions numeric,
  impact_value    numeric,
  impact_note     text,
  effort          text not null default 'medium',
  score           numeric not null default 0,
  rank            integer,
  status          text not null default 'open',
  history         jsonb not null default '[]'::jsonb,
  baseline        jsonb,
  predicted_metric    text,
  predicted_direction text,
  predicted_delta_pct numeric,
  verify_after    date,
  observed        jsonb,
  verdict         text not null default 'pending',
  verified_at     timestamptz,
  first_seen_at   timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  resolved_at     timestamptz,
  unique (workspace_id, stable_key)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'insights_severity_check') then
    alter table insights add constraint insights_severity_check
      check (severity in ('broken', 'warn', 'info', 'win'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_status_check') then
    alter table insights add constraint insights_status_check
      check (status in ('open', 'acted', 'ignored', 'resolved', 'regressed'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_verdict_check') then
    alter table insights add constraint insights_verdict_check
      check (verdict in ('pending', 'improved', 'no_change', 'worse', 'inconclusive'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_effort_check') then
    alter table insights add constraint insights_effort_check
      check (effort in ('small', 'medium', 'large'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_prediction_check') then
    alter table insights add constraint insights_prediction_check
      check (
        (predicted_metric is null and predicted_direction is null and verify_after is null)
        or (predicted_metric is not null and predicted_direction is not null and verify_after is not null)
      );
  end if;
end $$;

create index if not exists idx_insights_ws_open on insights (workspace_id, status, score desc);
create index if not exists idx_insights_ws_surface on insights (workspace_id, surface, rank);
create index if not exists idx_insights_verify_due on insights (verify_after) where verdict = 'pending';

create table if not exists insight_rule_stats (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  rule_id       text not null,
  fired         integer not null default 0,
  acted         integer not null default 0,
  ignored       integer not null default 0,
  improved      integer not null default 0,
  no_change     integer not null default 0,
  worse         integer not null default 0,
  precision     numeric,
  weight        numeric not null default 1.0,
  thresholds    jsonb not null default '{}'::jsonb,
  muted         boolean not null default false,
  muted_reason  text,
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, rule_id)
);

alter table insight_runs enable row level security;
alter table insights enable row level security;
alter table insight_rule_stats enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'insight_runs'
      and policyname = 'members read own insight runs'
  ) then
    create policy "members read own insight runs" on insight_runs for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'insights'
      and policyname = 'members read own insights'
  ) then
    create policy "members read own insights" on insights for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'insight_rule_stats'
      and policyname = 'members read own insight rule stats'
  ) then
    create policy "members read own insight rule stats" on insight_rule_stats for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
