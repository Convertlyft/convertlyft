set lock_timeout = '3s';
set statement_timeout = '30s';
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (upload_count) on table public.replay_recordings to cvl_cron;
    grant select (workspace_id, hash, last_ref_at), delete on table public.replay_blobs to cvl_cron;
  end if;
end $$;
