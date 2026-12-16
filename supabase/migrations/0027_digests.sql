create table if not exists digests (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  digest_date  date not null,
  computed_at  timestamptz not null,
  findings     jsonb not null default '[]'::jsonb,
  watched      jsonb not null default '{}'::jsonb,
  primary key (workspace_id, digest_date)
);

create index if not exists idx_digests_ws_date on digests (workspace_id, digest_date desc);

alter table digests enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'digests'
      and policyname = 'members read own digests'
  ) then
    create policy "members read own digests"
      on digests for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
