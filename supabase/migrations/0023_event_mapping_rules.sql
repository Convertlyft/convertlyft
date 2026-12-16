alter table event_mappings add column if not exists rule jsonb;

create table if not exists event_mappings_dedup_backup (
  workspace_id uuid        not null,
  event_key    text        not null,
  stage_id     uuid        not null,
  removed_at   timestamptz not null default now()
);

do $$
declare
  conflicts text;
begin
  select string_agg(workspace_id::text || ':' || event_key || ' -> {' || stages || '}', '; ')
    into conflicts
  from (
    select workspace_id, event_key,
           string_agg(distinct stage_id::text, ',') as stages
    from event_mappings
    where rule is null
    group by workspace_id, event_key
    having count(distinct stage_id) > 1
  ) disagreement;
  if conflicts is not null then
    raise exception 'event_mappings dedup aborted — duplicate keys disagree on stage: %', conflicts;
  end if;

  with ranked as (
    select ctid,
           row_number() over (partition by workspace_id, event_key order by ctid) as rn
    from event_mappings
    where rule is null
  ),
  removed as (
    delete from event_mappings m
    using ranked r
    where m.ctid = r.ctid and r.rn > 1
    returning m.workspace_id, m.event_key, m.stage_id
  )
  insert into event_mappings_dedup_backup (workspace_id, event_key, stage_id)
  select workspace_id, event_key, stage_id from removed;
end $$;

alter table event_mappings drop constraint if exists event_mappings_pkey;
create unique index if not exists event_mappings_ws_key_stage_uniq
  on event_mappings (workspace_id, event_key, stage_id);
