alter table content_drafts add column if not exists drafter text not null default 'owner';
alter table content_drafts add column if not exists dismissed_at timestamptz;
alter table content_drafts add column if not exists dismiss_reason text;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'content_drafts_status_check') then
    alter table content_drafts drop constraint content_drafts_status_check;
  end if;
  alter table content_drafts add constraint content_drafts_status_check
    check (status in ('draft', 'pushed', 'withdrawn'));

  if not exists (select 1 from pg_constraint where conname = 'content_drafts_drafter_check') then
    alter table content_drafts add constraint content_drafts_drafter_check
      check (drafter in ('owner', 'agent'));
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'content_drafts_dismiss_check') then
    alter table content_drafts add constraint content_drafts_dismiss_check
      check (dismiss_reason is null or dismissed_at is not null);
  end if;
end $$;

create index if not exists idx_content_drafts_ws_open
  on content_drafts (workspace_id, created_at desc)
  where dismissed_at is null;
