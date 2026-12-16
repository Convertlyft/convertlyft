do $$
begin
  if exists (select 1 from pg_constraint where conname = 'proposals_status_check') then
    alter table proposals drop constraint proposals_status_check;
  end if;
  alter table proposals add constraint proposals_status_check
    check (status in ('drafted', 'queued_for_approval', 'approved', 'applying', 'applied',
                      'apply_failed', 'rejected', 'superseded',
                      'reverting', 'reverted', 'revert_failed'));
end $$;

create unique index if not exists proposals_one_drafted_per_identity
  on proposals (workspace_id, fix_identity)
  where status = 'drafted';

alter table proposals
  add column if not exists drafted_by text not null default 'agent';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'proposals_drafted_by_check') then
    alter table proposals add constraint proposals_drafted_by_check
      check (drafted_by in ('agent', 'owner'));
  end if;
end $$;

alter table proposals
  add column if not exists dismissed_note text;

create table if not exists proposal_blocks (
  id           uuid not null primary key default gen_random_uuid(),
  proposal_id  uuid not null references proposals (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  kind         text not null,
  page_url     text not null,
  content      text not null,
  finding_id   text,
  position     integer not null default 0,
  released_at  timestamptz,
  copied_at    timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists proposal_blocks_proposal
  on proposal_blocks (proposal_id, position);

create index if not exists proposal_blocks_workspace
  on proposal_blocks (workspace_id);

create index if not exists proposal_blocks_uncopied
  on proposal_blocks (proposal_id)
  where released_at is not null and copied_at is null;

alter table proposal_blocks enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'proposal_blocks'
      and policyname = 'members read own proposal blocks'
  ) then
    create policy "members read own proposal blocks"
      on proposal_blocks for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

do $$
begin
  revoke all on proposal_blocks from anon, authenticated;
exception when undefined_object then
  null;
end $$;
