alter table replay_recordings add column if not exists format text not null default 'cvl';

comment on column replay_recordings.format is
  'Recorder format: cvl = previous recorder (replay_chunks / 0269 pack); rec1 = /rec.js, objects under object_path as a prefix (0285, E4).';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select (format) on table public.replay_recordings to cvl_local_ro;
  end if;
end $$;
