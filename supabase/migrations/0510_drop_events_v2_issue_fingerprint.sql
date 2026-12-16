set local lock_timeout = '2s';

do $$
begin
  if not coalesce((select i.indisvalid from pg_index i where i.indexrelid = to_regclass('public.idx_events_v2_issue_cover')), false) then
    raise exception '0510: idx_events_v2_issue_cover is missing or not valid; it must serve the error reads before idx_events_v2_issue_fingerprint goes (0450 runbook)';
  end if;
end $$;

drop index if exists public.idx_events_v2_issue_fingerprint;
