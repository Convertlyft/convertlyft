grant select on table public.seo_audit_runs to cvl_truth_ro;

comment on role cvl_truth_ro is
  'The truth helper (scripts/qa/truth.mjs, ops-vps only) — 0409, 0493. SELECT on sessions, replay_recordings, insights, insight_runs, todos, rollup_hour, rollup_state, heatmap_site_day, seo_audit_runs; workspaces (id, name, site_url, report_timezone, created_at). Read-only by role setting, 8 s statement timeout, no events_v2. Password set out of band.';
