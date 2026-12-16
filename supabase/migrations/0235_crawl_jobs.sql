create table if not exists crawl_jobs (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  token_id         text,
  run_id           text not null unique,
  url              text not null,
  max_pages        integer not null check (max_pages between 1 and 500),
  max_depth        integer check (max_depth between 0 and 50),
  mode             text not null default 'full' check (mode in ('full', 'links')),
  render           text not null default 'auto' check (render in ('auto', 'always', 'never')),
  webhook_url      text,
  webhook_secret   text,
  status           text not null default 'running' check (status in ('running', 'done', 'failed', 'cancelled')),
  pages_crawled    integer,
  reason           text,
  created_at       timestamptz not null default now(),
  finished_at      timestamptz,
  webhook_sent_at  timestamptz,
  webhook_status   integer,
  webhook_attempts integer not null default 0,
  check ((webhook_url is null) = (webhook_secret is null))
);

create index if not exists crawl_jobs_workspace_created_idx on crawl_jobs (workspace_id, created_at desc);
create index if not exists crawl_jobs_webhook_due_idx on crawl_jobs (finished_at)
  where webhook_url is not null and webhook_sent_at is null;

alter table crawl_jobs enable row level security;
do $$
begin
  revoke all on crawl_jobs from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.crawl_jobs to cvl_dashboard;
  end if;
end $$;

alter table api_tokens drop constraint if exists api_tokens_demo_no_write_scope;

alter table api_tokens add constraint api_tokens_demo_no_write_scope
  check (
    not is_demo
    or (
      array_to_string(scopes, ',') not like '%:write%'
      and not ('operator:run' = any (scopes))
      and not ('crawl:run' = any (scopes))
    )
  );
