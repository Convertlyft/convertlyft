alter table connections add column if not exists snippet_pushed_at timestamptz;
alter table connections add column if not exists snippet_confirmed_at timestamptz;

create index if not exists idx_connections_snippet_awaiting
  on connections (snippet_pushed_at)
  where snippet_pushed_at is not null and snippet_confirmed_at is null;
