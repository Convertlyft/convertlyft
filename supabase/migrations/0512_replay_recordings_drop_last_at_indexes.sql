set local lock_timeout = '2s';

do $$
begin
  if (select count(*) from pg_index i
       where i.indisvalid
         and i.indexrelid in (to_regclass('public.idx_replay_recordings_started'),
                              to_regclass('public.idx_replay_recordings_unpacked_started'))) <> 2 then
    raise exception '0512: 0508''s idx_replay_recordings_started and idx_replay_recordings_unpacked_started must exist and be valid before the last_at indexes go';
  end if;
end $$;

drop index if exists public.idx_replay_recordings_last_at;
drop index if exists public.idx_replay_recordings_unpacked;
alter table public.replay_recordings set (fillfactor = 80);
