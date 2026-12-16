alter table insight_runs
  add column if not exists suppressed_breakdown jsonb not null default '{}'::jsonb,
  add column if not exists suppressed_detail    jsonb not null default '[]'::jsonb,
  add column if not exists tiers_mode           text
    check (tiers_mode is null or tiers_mode in ('off', 'shadow', 'on'));

comment on column insight_runs.suppressed_breakdown is
  'Held-back candidates by reason: {chance, small, disagreed, internal: counts; muted, failed: [{ruleId, surface, n}]; visits}. {} on a run before 0271 — the page then says nothing rather than a blended number.';
comment on column insight_runs.suppressed_detail is
  'Which candidates were held back and why, capped at 200: [{ruleId, stableKey, code, reason, tier, n, of}].';
comment on column insight_runs.tiers_mode is
  'INSIGHT_TIERS for this run: on (strength tiers), shadow (old floor, tier recorded), off (old floor). NULL before 0271.';

alter table insights
  add column if not exists strength        text check (strength is null or strength in ('likely', 'early')),
  add column if not exists strength_basis  jsonb,
  add column if not exists not_rechecked   boolean not null default false,
  add column if not exists resolved_reason text,
  add column if not exists resolved_reading jsonb;

comment on column insights.strength is
  'Likely real or early signal, set only when the run had tiers on. NULL on a row written with tiers off or in shadow.';
comment on column insights.strength_basis is
  'What the chip prints: {tier, n, of, unit, window}. In shadow mode it records the tier the row WOULD have had.';
comment on column insights.not_rechecked is
  'True while the check that raised this row failed to run this week: the row stays open rather than reading as resolved.';
comment on column insights.resolved_reason is
  'Why the weekly check stopped raising this row: chance, muted, disagreed, below_bar, not_measured, did_not_fire, expected (leaving the page is expected: thank-you, confirmation, legal, a funnel end), rolled_up (a crawl problem now in the smaller-problems roll-up). NULL while open, and on a row resolved before 0271.';
comment on column insights.resolved_reading is
  'The reading at the run that stopped raising it: {metric, was: {value, of}, now: {value, of} | null}.';

alter table insight_rule_stats
  add column if not exists muted_level numeric;

comment on column insight_rule_stats.muted_level is
  'The biggest impact this rule''s findings had at its first muted run. A finding at twice this level is raised anyway. Cleared on unmute.';
