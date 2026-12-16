create table if not exists api_quota (
  credential   text        not null,
  scope        text        not null,
  bucket       text        not null check (bucket in ('minute', 'day')),
  bucket_start timestamptz not null,
  count        bigint      not null default 0,
  primary key (credential, scope, bucket, bucket_start)
);

create index if not exists api_quota_bucket_start_idx on api_quota (bucket_start);
