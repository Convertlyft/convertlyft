alter table replay_recordings add column if not exists friction_score real;
alter table replay_recordings add column if not exists friction_scored_at timestamptz;

comment on column replay_recordings.friction_score is
  'E8 (0287): weighted sum of this visit''s frustration signals over the site''s own 30-day mean per recording; 0 = none. Null = not scored yet.';

create index if not exists idx_replay_recordings_ws_friction
  on replay_recordings (workspace_id, friction_score desc nulls last, started_at desc, session_id desc);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select (friction_score, friction_scored_at) on table public.replay_recordings to cvl_local_ro;
    grant update (friction_score, friction_scored_at) on table public.replay_recordings to cvl_local_ro;
  end if;
end $$;
