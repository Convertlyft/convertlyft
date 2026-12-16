create table if not exists seo_research_results (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  tool         text not null,
  args_key     text not null,
  args         jsonb not null,
  result       jsonb not null,
  cost_usd     numeric(12, 6) not null default 0 check (cost_usd >= 0),
  fetched_at   timestamptz not null default now(),
  unique (workspace_id, tool, args_key)
);
create index if not exists seo_research_results_ws_recent_idx
  on seo_research_results (workspace_id, fetched_at desc);

create table if not exists api_tool_usage (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  tool         text not null,
  calls        integer not null default 0 check (calls >= 0),
  tokens       bigint not null default 0 check (tokens >= 0),
  primary key (workspace_id, day, tool)
);

alter table seo_research_results enable row level security;
alter table api_tool_usage enable row level security;

do $$
begin
  revoke all on seo_research_results from anon, authenticated;
  revoke all on api_tool_usage from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table public.seo_research_results from cvl_local_ro;
    revoke all on table public.api_tool_usage from cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_research_results to cvl_dashboard;
    grant select, insert, update, delete on table public.api_tool_usage to cvl_dashboard;
  end if;
end $$;

comment on table seo_research_results is
  'Agent Surface S11 (D17): stored answers of the any-domain SEO research tools, one per (site, tool, question). Reading one again is free; refresh buys again.';
comment on table api_tool_usage is
  'Agent Surface S11 (D31): answers per (site, UTC day, tool) and their estimated size in tokens — what moved out of tool results into cvl_usage.';
