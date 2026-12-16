create schema if not exists corpus;

create table if not exists corpus.internal_domains (
  domain text primary key check (domain = lower(domain) and domain !~ '^www\.')
);

insert into corpus.internal_domains (domain) values
  ('convertlyft.example'), ('harbortools.example'), ('northlaw.example'), ('publiclaw.example'),
  ('calmshop.example'), ('pearlfashion.example'), ('asternews.example'), ('anchortrade.example'), ('dunesconsult.example')
on conflict (domain) do nothing;

create table if not exists corpus.internal_users (
  user_id uuid primary key
);

insert into corpus.internal_users (user_id) values
  ('3163d004-e9c7-4d0a-b1ac-29f4aa9bc6c2'),
  ('478ada47-b3c8-473a-9d4f-99a911654e14'),
  ('49ae921b-ba8d-4568-a4ca-f7b3a865d772'),
  ('25bf067c-12b4-412a-82db-f22c3359ea0e'),
  ('e3d14716-7b03-459b-b723-2ead0205e6b6'),
  ('a6a61dbe-3ed7-455b-af0b-c301fddf3615')
on conflict (user_id) do nothing;

create table if not exists corpus.builds (
  build_sha       text primary key check (build_sha ~ '^[0-9a-f]{7,40}$'),
  verified_types  jsonb,
  verified_fields jsonb,
  first_seen_at   timestamptz not null default now()
);

create table if not exists corpus.catalogues (
  catalogue_version text primary key,
  checks            jsonb not null,
  issues            jsonb not null,
  fire_when_false   jsonb not null,
  first_seen_at     timestamptz not null default now()
);

create table if not exists corpus.runs (
  run_id               uuid primary key,
  run_started_at       timestamptz,
  finished_at          timestamptz,
  start_url            text,
  start_host           text,
  status               text check (status in ('running', 'done', 'failed', 'cancelled', 'interrupted')),
  origin               text check (origin in ('app', 'free-scan', 'api', 'mcp', 'cli', 'schedule', 'unknown')),
  cohort               text check (cohort in ('internal', 'external', 'research-sample')),
  workspace_id         text,
  config               jsonb,
  summary              jsonb,
  max_pages            integer,
  pages_crawled        integer,
  pages_in_queue       integer,
  build_sha            text,
  catalogue_version    text,
  formula_version      text,
  url_identity_version integer,
  stamps_mixed         boolean,
  prior_stamps         jsonb,
  rollup_ran           boolean,
  ship_seq             bigint not null default 0,
  corpus_state         text not null default 'open' check (corpus_state in ('open', 'sealed', 'lost')),
  sealed_counts        jsonb,
  sealed_at            timestamptz,
  lost_reason          text,
  lost_at              timestamptz,
  first_seen_at        timestamptz not null default now(),
  last_shipped_at      timestamptz
);

create table if not exists corpus.blobs (
  sha256       bytea primary key check (octet_length(sha256) = 32),
  kind         text not null check (kind in ('html', 'rendered', 'robots', 'sitemap', 'llms', 'stylesheet')),
  raw_length   integer not null check (raw_length >= 0),
  codec        text not null default 'zstd' check (codec = 'zstd'),
  data         bytea not null,
  first_run_id uuid not null,
  created_at   timestamptz not null default now()
);
alter table corpus.blobs alter column data set storage external;

create table if not exists corpus.pages (
  run_id                uuid not null references corpus.runs (run_id),
  url                   text not null,
  run_started_at        timestamptz not null,
  ship_seq              bigint not null,
  row_seq               bigint not null,
  page_id               text,
  status_code           integer,
  depth                 integer,
  referrer              text,
  headers               jsonb,
  links                 jsonb,
  redirect_chain        jsonb,
  checks                jsonb not null,
  timing_total_ms       double precision,
  timing_ttfb_ms        double precision,
  error                 text,
  created_at            timestamptz,
  title                 text,
  description           text,
  h1                    text,
  canonical             text,
  title_length          integer,
  description_length    integer,
  resources             jsonb,
  axe_violations        jsonb,
  timing_lcp_ms         double precision,
  timing_cls            double precision,
  timing_tbt_ms         double precision,
  timing_transfer_bytes double precision,
  timing_settle_ms      double precision,
  redirect_hops         integer,
  final_url             text,
  final_status          integer,
  blocked_by_robots     boolean,
  robots_rule           text,
  from_sitemap          boolean,
  body_audited          boolean,
  timing_probe_ms       double precision,
  webmcp                jsonb,
  html_sha256           bytea references corpus.blobs (sha256),
  rendered_sha256       bytea references corpus.blobs (sha256),
  primary key (run_id, url)
);

create table if not exists corpus.findings (
  run_id         uuid not null references corpus.runs (run_id),
  finding_key    text not null,
  url            text not null,
  issue_id       text not null,
  severity       text not null,
  category       text not null,
  run_started_at timestamptz not null,
  ship_seq       bigint not null,
  primary key (run_id, finding_key),
  check (finding_key = 'crawl:' || url || '#' || issue_id)
);

create table if not exists corpus.run_reports (
  run_id         uuid not null references corpus.runs (run_id),
  kind           text not null,
  data           jsonb,
  created_at     timestamptz,
  run_started_at timestamptz not null,
  ship_seq       bigint not null,
  primary key (run_id, kind)
);

create table if not exists corpus.extractions (
  run_id         uuid not null references corpus.runs (run_id),
  url            text not null,
  name           text not null,
  ordinal        integer not null,
  value          text not null,
  run_started_at timestamptz not null,
  ship_seq       bigint not null,
  primary key (run_id, url, name, ordinal)
);

create table if not exists corpus.searches (
  run_id         uuid not null references corpus.runs (run_id),
  url            text not null,
  name           text not null,
  count          integer not null,
  matched        boolean,
  negate         boolean not null,
  error          text,
  run_started_at timestamptz not null,
  ship_seq       bigint not null,
  primary key (run_id, url, name)
);

create table if not exists corpus.labels (
  label_id        uuid primary key default gen_random_uuid(),
  body_sha256     bytea check (body_sha256 is null or octet_length(body_sha256) = 32),
  url             text not null,
  issue_id        text not null,
  truth           text not null check (truth in ('present', 'absent', 'abstains', 'unknown')),
  because         text,
  error_locus     text,
  scope           text,
  adjudicator     text,
  channel         text not null check (channel in ('owner', 'staff', 'field-trial', 'customer')),
  sampling_reason text,
  inclusion_prob  double precision check (inclusion_prob is null or (inclusion_prob > 0 and inclusion_prob <= 1)),
  rubric_version  text,
  spec_revision   text,
  supersedes      uuid references corpus.labels (label_id),
  created_at      timestamptz not null default now()
);

alter table corpus.internal_domains enable row level security;
alter table corpus.internal_users   enable row level security;
alter table corpus.builds           enable row level security;
alter table corpus.catalogues       enable row level security;
alter table corpus.runs             enable row level security;
alter table corpus.blobs            enable row level security;
alter table corpus.pages            enable row level security;
alter table corpus.findings         enable row level security;
alter table corpus.run_reports      enable row level security;
alter table corpus.extractions      enable row level security;
alter table corpus.searches         enable row level security;
alter table corpus.labels           enable row level security;

create or replace function corpus.upsert_run(p_run jsonb)
returns jsonb
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_id      uuid   := (p_run ->> 'run_id')::uuid;
  v_seq     bigint := (p_run ->> 'ship_seq')::bigint;
  v_url     text   := p_run ->> 'start_url';
  v_ws      text   := p_run ->> 'workspace_id';
  v_build   text   := p_run ->> 'build_sha';
  v_cat     text   := p_run ->> 'catalogue_version';
  v_host    text;
  v_cohort  text;
  v_unknown text;
  v_stored  corpus.runs;
begin
  select string_agg(k, ', ' order by k) into v_unknown
    from jsonb_object_keys(p_run) as k
   where k <> all (array[
     'run_id', 'ship_seq', 'start_url', 'status', 'origin', 'workspace_id', 'run_started_at', 'finished_at',
     'config', 'summary', 'max_pages', 'pages_crawled', 'pages_in_queue', 'build_sha', 'catalogue_version',
     'formula_version', 'url_identity_version', 'stamps_mixed', 'prior_stamps', 'rollup_ran',
     'build_verdict', 'catalogue']);
  if v_unknown is not null then
    raise exception 'upsert_run: unknown key(s) %', v_unknown;
  end if;
  if v_id is null or v_seq is null or v_seq < 1 then
    raise exception 'upsert_run: run_id and a positive ship_seq are required';
  end if;
  if (p_run ->> 'run_started_at') is null or v_url is null then
    raise exception 'upsert_run: run % has no run_started_at or start_url', v_id;
  end if;

  select * into v_stored from corpus.runs where run_id = v_id for update;
  if found and v_stored.ship_seq > v_seq then
    return jsonb_build_object('accepted', false, 'ship_seq', v_stored.ship_seq,
                              'cohort', v_stored.cohort, 'corpus_state', v_stored.corpus_state);
  end if;

  if v_build is not null then
    insert into corpus.builds as b (build_sha, verified_types, verified_fields)
    values (v_build, p_run #> '{build_verdict,verified_types}', p_run #> '{build_verdict,verified_fields}')
    on conflict (build_sha) do update
      set verified_types  = coalesce(b.verified_types, excluded.verified_types),
          verified_fields = coalesce(b.verified_fields, excluded.verified_fields);
  end if;
  if v_cat is not null and p_run ? 'catalogue' then
    insert into corpus.catalogues (catalogue_version, checks, issues, fire_when_false)
    values (v_cat, p_run #> '{catalogue,checks}', p_run #> '{catalogue,issues}',
            p_run #> '{catalogue,fire_when_false}')
    on conflict (catalogue_version) do nothing;
  end if;

  v_host := lower(substring(v_url from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^@/?#]*@)?([^/:?#]+)'));
  v_cohort := case
    when exists (select 1 from corpus.internal_domains d
                  where v_host = d.domain or right(v_host, length(d.domain) + 1) = '.' || d.domain)
      then 'internal'
    when v_ws ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.workspace_members m
                   join corpus.internal_users u on u.user_id = m.user_id
                  where m.workspace_id = v_ws::uuid and m.role = 'owner' and m.removed_at is null)
      then 'internal'
    else 'external'
  end;

  insert into corpus.runs as r (
    run_id, run_started_at, finished_at, start_url, start_host, status, origin, cohort,
    workspace_id, config, summary, max_pages, pages_crawled, pages_in_queue,
    build_sha, catalogue_version, formula_version, url_identity_version, stamps_mixed, prior_stamps,
    rollup_ran, ship_seq, corpus_state, last_shipped_at)
  values (
    v_id, (p_run ->> 'run_started_at')::timestamptz, (p_run ->> 'finished_at')::timestamptz,
    v_url, v_host, p_run ->> 'status', coalesce(p_run ->> 'origin', 'unknown'), v_cohort,
    v_ws, p_run -> 'config', p_run -> 'summary', (p_run ->> 'max_pages')::integer,
    (p_run ->> 'pages_crawled')::integer, (p_run ->> 'pages_in_queue')::integer,
    v_build, v_cat, p_run ->> 'formula_version', (p_run ->> 'url_identity_version')::integer,
    (p_run ->> 'stamps_mixed')::boolean, p_run -> 'prior_stamps',
    (p_run ->> 'rollup_ran')::boolean, v_seq, 'open', now())
  on conflict (run_id) do update set
    run_started_at       = excluded.run_started_at,
    finished_at          = excluded.finished_at,
    start_url            = excluded.start_url,
    start_host           = excluded.start_host,
    status               = excluded.status,
    origin               = excluded.origin,
    cohort               = coalesce(r.cohort, excluded.cohort),
    workspace_id         = excluded.workspace_id,
    config               = excluded.config,
    summary              = excluded.summary,
    max_pages            = excluded.max_pages,
    pages_crawled        = excluded.pages_crawled,
    pages_in_queue       = excluded.pages_in_queue,
    build_sha            = excluded.build_sha,
    catalogue_version    = excluded.catalogue_version,
    formula_version      = excluded.formula_version,
    url_identity_version = excluded.url_identity_version,
    stamps_mixed         = excluded.stamps_mixed,
    prior_stamps         = excluded.prior_stamps,
    rollup_ran           = excluded.rollup_ran,
    corpus_state         = case when r.ship_seq = excluded.ship_seq then r.corpus_state else 'open' end,
    sealed_at            = case when r.ship_seq = excluded.ship_seq then r.sealed_at end,
    sealed_counts        = case when r.ship_seq = excluded.ship_seq then r.sealed_counts end,
    ship_seq             = excluded.ship_seq,
    last_shipped_at      = now()
  returning * into v_stored;

  return jsonb_build_object('accepted', true, 'ship_seq', v_stored.ship_seq,
                            'cohort', v_stored.cohort, 'corpus_state', v_stored.corpus_state);
end;
$$;

create or replace function corpus.merge_rows(p_table text, p_rows jsonb[])
returns integer
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_key     text;
  v_rel     regclass;
  v_cols    text;
  v_sel     text;
  v_upd     text;
  v_unknown text;
  v_n       integer;
begin
  v_key := case p_table
    when 'pages'       then 'run_id, url'
    when 'findings'    then 'run_id, finding_key'
    when 'run_reports' then 'run_id, kind'
    when 'extractions' then 'run_id, url, name, ordinal'
    when 'searches'    then 'run_id, url, name'
  end;
  if v_key is null then
    raise exception 'merge_rows: % is not a mirrored table', p_table;
  end if;
  if p_rows is null or cardinality(p_rows) = 0 then
    return 0;
  end if;
  v_rel := format('corpus.%I', p_table)::regclass;

  select string_agg(distinct k, ', ') into v_unknown
    from unnest(p_rows) as j(row_doc), jsonb_object_keys(j.row_doc) as k
   where k not in (select attname from pg_attribute
                    where attrelid = v_rel and attnum > 0 and not attisdropped);
  if v_unknown is not null then
    raise exception 'merge_rows(%): unknown column(s) %', p_table, v_unknown;
  end if;

  if exists (
    select 1 from unnest(p_rows) as j(row_doc)
      left join corpus.runs r on r.run_id = (j.row_doc ->> 'run_id')::uuid
     where r.run_id is null or r.run_started_at is null
        or (j.row_doc ->> 'ship_seq')::bigint is distinct from r.ship_seq
  ) then
    raise exception 'merge_rows(%): a row names a run that was not upserted, or a ship_seq that is not the run''s current one', p_table;
  end if;

  select string_agg(quote_ident(attname), ', ' order by attnum),
         string_agg(case when attname = 'run_started_at' then 'r.run_started_at'
                         else 'x.' || quote_ident(attname) end, ', ' order by attnum),
         string_agg(case when attname in ('html_sha256', 'rendered_sha256')
                         then format('%1$I = coalesce(excluded.%1$I, t.%1$I)', attname)
                         else format('%1$I = excluded.%1$I', attname) end, ', ' order by attnum)
    into v_cols, v_sel, v_upd
    from pg_attribute
   where attrelid = v_rel and attnum > 0 and not attisdropped;

  execute format(
    'insert into corpus.%1$I as t (%2$s)
     select %3$s
       from (select distinct on (%4$s) x.*
               from unnest($1) with ordinality as u(row_doc, n),
                    lateral jsonb_populate_record(null::corpus.%1$I, u.row_doc) as x
              order by %4$s, u.n desc) as x
       join corpus.runs r on r.run_id = x.run_id
     on conflict (%4$s) do update set %5$s
      where t.ship_seq < excluded.ship_seq',
    p_table, v_cols, v_sel, v_key, v_upd)
  using p_rows;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function corpus.merge_blobs(p_run_id uuid, p_blobs jsonb[])
returns integer
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_n integer;
begin
  if not exists (select 1 from corpus.runs where run_id = p_run_id and run_started_at is not null) then
    raise exception 'merge_blobs: run % was not upserted', p_run_id;
  end if;
  if p_blobs is null or cardinality(p_blobs) = 0 then
    return 0;
  end if;
  insert into corpus.blobs (sha256, kind, raw_length, codec, data, first_run_id)
  select decode(b ->> 'sha256', 'hex'), b ->> 'kind', (b ->> 'raw_length')::integer,
         coalesce(b ->> 'codec', 'zstd'), decode(b ->> 'data', 'base64'), p_run_id
    from unnest(p_blobs) as b
  on conflict (sha256) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function corpus.seal_run(p_run_id uuid, p_ship_seq bigint, p_expected jsonb)
returns jsonb
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_run      corpus.runs;
  v_stored   jsonb;
  v_stale    jsonb;
  v_mismatch jsonb := '{}'::jsonb;
  v_t        text;
begin
  select * into v_run from corpus.runs where run_id = p_run_id for update;
  if not found or v_run.run_started_at is null then
    return jsonb_build_object('run', 'not shipped');
  end if;
  if v_run.ship_seq is distinct from p_ship_seq then
    return jsonb_build_object('ship_seq', jsonb_build_object('expected', p_ship_seq, 'stored', v_run.ship_seq));
  end if;

  v_stored := jsonb_build_object(
    'pages',       (select count(*) from corpus.pages       where run_id = p_run_id and ship_seq = p_ship_seq),
    'findings',    (select count(*) from corpus.findings    where run_id = p_run_id and ship_seq = p_ship_seq),
    'run_reports', (select count(*) from corpus.run_reports where run_id = p_run_id and ship_seq = p_ship_seq),
    'extractions', (select count(*) from corpus.extractions where run_id = p_run_id and ship_seq = p_ship_seq),
    'searches',    (select count(*) from corpus.searches    where run_id = p_run_id and ship_seq = p_ship_seq),
    'blobs',       (select count(distinct s)
                      from corpus.pages p,
                           lateral (values (p.html_sha256), (p.rendered_sha256)) as v(s)
                     where p.run_id = p_run_id and p.ship_seq = p_ship_seq and s is not null));
  v_stale := jsonb_build_object(
    'pages',       (select count(*) from corpus.pages       where run_id = p_run_id and ship_seq <> p_ship_seq),
    'findings',    (select count(*) from corpus.findings    where run_id = p_run_id and ship_seq <> p_ship_seq),
    'run_reports', (select count(*) from corpus.run_reports where run_id = p_run_id and ship_seq <> p_ship_seq),
    'extractions', (select count(*) from corpus.extractions where run_id = p_run_id and ship_seq <> p_ship_seq),
    'searches',    (select count(*) from corpus.searches    where run_id = p_run_id and ship_seq <> p_ship_seq),
    'blobs',       0);

  foreach v_t in array array['pages', 'findings', 'run_reports', 'extractions', 'searches', 'blobs'] loop
    if (p_expected -> v_t) is distinct from (v_stored -> v_t) or (v_stale ->> v_t)::bigint <> 0 then
      v_mismatch := v_mismatch || jsonb_build_object(v_t, jsonb_build_object(
        'expected', p_expected -> v_t, 'stored', v_stored -> v_t, 'stale', v_stale -> v_t));
    end if;
  end loop;
  if v_mismatch <> '{}'::jsonb then
    return v_mismatch;
  end if;

  update corpus.runs
     set corpus_state = 'sealed', sealed_counts = v_stored, sealed_at = coalesce(sealed_at, now())
   where run_id = p_run_id;
  return to_jsonb('sealed'::text);
end;
$$;

create or replace function corpus.mark_lost(p_run_id uuid, p_reason text)
returns text
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_state text;
begin
  if p_run_id is null or p_reason is null or btrim(p_reason) = '' then
    raise exception 'mark_lost: a run id and a reason are required';
  end if;
  insert into corpus.runs as r (run_id, corpus_state, lost_reason, lost_at)
  values (p_run_id, 'lost', p_reason, now())
  on conflict (run_id) do update set
    corpus_state = case when r.corpus_state = 'sealed' then 'sealed' else 'lost' end,
    lost_reason  = case when r.corpus_state = 'sealed' then r.lost_reason else excluded.lost_reason end,
    lost_at      = case when r.corpus_state = 'sealed' then r.lost_at else excluded.lost_at end
  returning corpus_state into v_state;
  return v_state;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'corpus_ingest') then
    create role corpus_ingest login;
  end if;
end $$;

revoke all on schema corpus from public;
revoke all on all tables in schema corpus from public;
revoke all on all sequences in schema corpus from public;
revoke all on all functions in schema corpus from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  execute 'revoke all on schema corpus from anon, authenticated';
  execute 'revoke all on all tables in schema corpus from anon, authenticated';
  execute 'revoke all on all sequences in schema corpus from anon, authenticated';
  execute 'revoke all on all functions in schema corpus from anon, authenticated';
end $$;

grant usage on schema corpus to corpus_ingest;
grant execute on function corpus.upsert_run(jsonb)           to corpus_ingest;
grant execute on function corpus.merge_rows(text, jsonb[])   to corpus_ingest;
grant execute on function corpus.merge_blobs(uuid, jsonb[])  to corpus_ingest;
grant execute on function corpus.seal_run(uuid, bigint, jsonb) to corpus_ingest;
grant execute on function corpus.mark_lost(uuid, text)       to corpus_ingest;
