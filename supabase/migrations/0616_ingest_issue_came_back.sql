grant select (fix_marked_at), update (status, substatus, resolved_at, fix_marked_at, fix_marker_source, fix_baseline)
  on table public.issue_groups to cvl_ingest;
