create table if not exists job_runs (
  id        bigserial   primary key,
  job       text        not null,
  ran_at    timestamptz not null default now(),
  outcome   text        not null,
  counts    jsonb       not null default '{}'::jsonb,
  detail    text
);

create index if not exists job_runs_job_ran_at_idx on job_runs (job, ran_at desc);
