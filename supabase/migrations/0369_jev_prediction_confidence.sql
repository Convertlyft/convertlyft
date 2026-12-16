alter table public.error_owner_predictions add column if not exists confidence real
  check (confidence is null or (confidence >= 0 and confidence <= 1));
alter table public.error_owner_predictions add column if not exists probabilities jsonb
  check (probabilities is null or jsonb_typeof(probabilities) = 'object');
comment on column public.error_owner_predictions.confidence is
  'Jev''s confidence in its chosen owner, 0..1, as the vendor sent it (0369); null for rule rows and older Jev rows.';
comment on column public.error_owner_predictions.probabilities is
  'Jev''s per-label probabilities, as the vendor sent them (0369); null when none were sent.';

grant select (id, workspace_id, fingerprint, predicted, source, reason, rules_version, predicted_at, truth, truth_at, confidence)
  on table public.error_owner_predictions to cvl_admin;
grant update (truth, truth_at, truth_by) on table public.error_owner_predictions to cvl_admin;
grant select (workspace_id, fingerprint, title) on table public.issue_groups to cvl_admin;
