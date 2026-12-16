alter table insights add column if not exists lane           text;
alter table insights add column if not exists evidence_class text;
alter table insights add column if not exists claim_class    text;
alter table insights add column if not exists lane_state     text;
alter table insights add column if not exists below_floor    boolean;
alter table insights add column if not exists refusal_guard  text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'insights_lane_check') then
    alter table insights add constraint insights_lane_check
      check (lane is null or lane in ('search', 'paid', 'conversion'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_evidence_class_check') then
    alter table insights add constraint insights_evidence_class_check
      check (evidence_class is null or evidence_class in
        ('measured', 'indexed', 'modelled', 'platform-reported', 'DDA-modelled', 'GA4-imported'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_claim_class_check') then
    alter table insights add constraint insights_claim_class_check
      check (claim_class is null or claim_class in ('R', 'E', 'C', 'H'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'insights_lane_state_check') then
    alter table insights add constraint insights_lane_state_check
      check (lane_state is null or lane_state in
        ('ok', 'broken', 'below_floor', 'absent', 'refused'));
  end if;
end $$;

create index if not exists insights_workspace_lane_idx on insights (workspace_id, lane);
