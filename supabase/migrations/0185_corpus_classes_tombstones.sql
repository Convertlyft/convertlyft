alter table corpus.runs add column if not exists data_class text check (data_class in ('P', 'A'));
alter table corpus.runs add column if not exists tombstoned_at timestamptz;
alter table corpus.runs add column if not exists tombstone_reason text
  check (tombstone_reason in ('run-delete', 'workspace-delete'));
alter table corpus.pages add column if not exists data_class text check (data_class in ('P', 'A'));
alter table corpus.findings add column if not exists data_class text check (data_class in ('P', 'A'));
alter table corpus.run_reports add column if not exists data_class text check (data_class in ('P', 'A'));
alter table corpus.extractions add column if not exists data_class text check (data_class = 'A');
alter table corpus.searches add column if not exists data_class text check (data_class = 'A');
alter table corpus.blobs add column if not exists data_class text check (data_class in ('P', 'A'));

update corpus.runs
   set data_class = case
     when config is null or jsonb_typeof(config) <> 'object' then 'A'
     when jsonb_typeof(config -> 'headers') = 'object' and config -> 'headers' <> '{}'::jsonb then 'A'
     when jsonb_typeof(config -> 'proxy') = 'object'
      and ((config -> 'proxy') ? 'username' or (config -> 'proxy') ? 'password'
           or coalesce(config #>> '{proxy,server}', '') ~ '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*@') then 'A'
     else 'P'
   end
 where data_class is null and run_started_at is not null;
update corpus.pages p set data_class = coalesce(r.data_class, 'A')
  from corpus.runs r where r.run_id = p.run_id and p.data_class is null;
update corpus.findings f set data_class = coalesce(r.data_class, 'A')
  from corpus.runs r where r.run_id = f.run_id and f.data_class is null;
update corpus.run_reports x set data_class = coalesce(r.data_class, 'A')
  from corpus.runs r where r.run_id = x.run_id and x.data_class is null;
update corpus.extractions set data_class = 'A' where data_class is null;
update corpus.searches set data_class = 'A' where data_class is null;
update corpus.blobs b
   set data_class = case when exists (
         select 1 from corpus.pages p
          where (p.html_sha256 = b.sha256 or p.rendered_sha256 = b.sha256) and p.data_class = 'P')
       then 'P' else 'A' end
 where data_class is null;

alter table corpus.pages alter column data_class set not null;
alter table corpus.findings alter column data_class set not null;
alter table corpus.run_reports alter column data_class set not null;
alter table corpus.extractions alter column data_class set not null;
alter table corpus.searches alter column data_class set not null;
alter table corpus.blobs alter column data_class set not null;

create index if not exists corpus_pages_html_sha256_idx on corpus.pages (html_sha256);
create index if not exists corpus_pages_rendered_sha256_idx on corpus.pages (rendered_sha256);
create index if not exists corpus_runs_workspace_id_idx on corpus.runs (workspace_id);

create table if not exists corpus.forgotten_workspaces (
  workspace_id text primary key,
  forgotten_at timestamptz not null default now()
);
alter table corpus.forgotten_workspaces enable row level security;

create or replace function corpus.carries_gsc(p_doc jsonb)
returns boolean
language sql
immutable
set search_path = corpus, pg_temp
as $$
  select jsonb_path_exists(p_doc,
           'strict $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^gsc(_|$)" flag "i")')
      or jsonb_path_exists(p_doc,
           'strict $.** ? (@.type() == "object").keyvalue() ? ((@.key == "discovered_via" || @.key == "via" || @.key == "source") && @.value == "gsc")')
$$;

create or replace function corpus.forget_class_a(p_run_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_shas     bytea[];
  v_locked   bytea[];
  v_findings integer;
  v_pages    integer;
  v_reports  integer;
  v_extract  integer;
  v_search   integer;
  v_blobs    integer;
begin
  select coalesce(array_agg(distinct s), '{}') into v_shas
    from (select v.s
            from corpus.pages p, lateral (values (p.html_sha256), (p.rendered_sha256)) as v(s)
           where p.run_id = p_run_id and p.data_class = 'A' and v.s is not null
          union
          select b.sha256 from corpus.blobs b where b.first_run_id = p_run_id and b.data_class = 'A') as c(s);

  delete from corpus.findings    where run_id = p_run_id and data_class = 'A';
  get diagnostics v_findings = row_count;
  delete from corpus.pages       where run_id = p_run_id and data_class = 'A';
  get diagnostics v_pages = row_count;
  delete from corpus.run_reports where run_id = p_run_id and data_class = 'A';
  get diagnostics v_reports = row_count;
  delete from corpus.extractions where run_id = p_run_id;
  get diagnostics v_extract = row_count;
  delete from corpus.searches    where run_id = p_run_id;
  get diagnostics v_search = row_count;

  select coalesce(array_agg(c.sha256), '{}') into v_locked
    from (select sha256 from corpus.blobs
           where sha256 = any (v_shas) and data_class = 'A'
           for update skip locked) as c;
  delete from corpus.blobs b
   where b.sha256 = any (v_locked)
     and not exists (select 1 from corpus.pages p where p.html_sha256 = b.sha256)
     and not exists (select 1 from corpus.pages p where p.rendered_sha256 = b.sha256);
  get diagnostics v_blobs = row_count;

  update corpus.runs
     set config  = null,
         summary = case when data_class = 'P' then summary end
   where run_id = p_run_id;

  return jsonb_build_object('pages', v_pages, 'findings', v_findings, 'run_reports', v_reports,
                            'extractions', v_extract, 'searches', v_search, 'blobs', v_blobs);
end;
$$;

create or replace function corpus.tombstone_run(p_run_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_run corpus.runs;
begin
  if p_run_id is null then
    raise exception 'tombstone_run: a run id is required';
  end if;
  insert into corpus.runs as r (run_id, tombstoned_at, tombstone_reason)
  values (p_run_id, now(), 'run-delete')
  on conflict (run_id) do update set
    tombstoned_at    = coalesce(r.tombstoned_at, excluded.tombstoned_at),
    tombstone_reason = coalesce(r.tombstone_reason, excluded.tombstone_reason)
  returning * into v_run;
  return jsonb_build_object('run_id', p_run_id, 'tombstoned_at', v_run.tombstoned_at,
                            'reason', v_run.tombstone_reason, 'removed', corpus.forget_class_a(p_run_id));
end;
$$;

create or replace function corpus.forget_workspace()
returns trigger
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_ws  text := old.id::text;
  v_run uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('corpus.workspace:' || v_ws, 0));
  insert into corpus.forgotten_workspaces (workspace_id) values (v_ws) on conflict do nothing;
  for v_run in select run_id from corpus.runs where workspace_id = v_ws order by run_id for update loop
    update corpus.runs
       set tombstoned_at    = coalesce(tombstoned_at, now()),
           tombstone_reason = coalesce(tombstone_reason, 'workspace-delete')
     where run_id = v_run;
    perform corpus.forget_class_a(v_run);
  end loop;
  return old;
end;
$$;

drop trigger if exists corpus_forget_workspace on public.workspaces;
create trigger corpus_forget_workspace
  after delete on public.workspaces
  for each row execute function corpus.forget_workspace();

insert into corpus.forgotten_workspaces (workspace_id)
select distinct r.workspace_id
  from corpus.runs r
 where r.workspace_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   and not exists (select 1 from public.workspaces w where w.id::text = lower(r.workspace_id))
on conflict (workspace_id) do nothing;

do $$
declare
  v_run uuid;
begin
  for v_run in
    select r.run_id from corpus.runs r join corpus.forgotten_workspaces f on f.workspace_id = r.workspace_id
     where r.tombstoned_at is null order by r.run_id
  loop
    update corpus.runs set tombstoned_at = now(), tombstone_reason = 'workspace-delete' where run_id = v_run;
    perform corpus.forget_class_a(v_run);
  end loop;
end $$;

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
  v_class   text   := coalesce(p_run ->> 'data_class', 'A');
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
     'build_verdict', 'catalogue', 'data_class']);
  if v_unknown is not null then
    raise exception 'upsert_run: unknown key(s) %', v_unknown;
  end if;
  if v_id is null or v_seq is null or v_seq < 1 then
    raise exception 'upsert_run: run_id and a positive ship_seq are required';
  end if;
  if (p_run ->> 'run_started_at') is null or v_url is null then
    raise exception 'upsert_run: run % has no run_started_at or start_url', v_id;
  end if;
  if v_class not in ('P', 'A') then
    raise exception 'upsert_run: run % has data class %, not P or A', v_id, v_class;
  end if;

  if v_ws is not null then
    perform pg_advisory_xact_lock(hashtextextended('corpus.workspace:' || v_ws, 0));
  end if;

  select * into v_stored from corpus.runs where run_id = v_id for update;
  if found and v_stored.tombstoned_at is not null then
    return jsonb_build_object('accepted', false, 'ship_seq', v_stored.ship_seq, 'cohort', v_stored.cohort,
                              'corpus_state', v_stored.corpus_state, 'tombstoned', true);
  end if;
  if v_ws is not null and exists (select 1 from corpus.forgotten_workspaces where workspace_id = v_ws) then
    insert into corpus.runs as r (run_id, workspace_id, tombstoned_at, tombstone_reason)
    values (v_id, v_ws, now(), 'workspace-delete')
    on conflict (run_id) do update set
      tombstoned_at    = coalesce(r.tombstoned_at, excluded.tombstoned_at),
      tombstone_reason = coalesce(r.tombstone_reason, excluded.tombstone_reason)
    returning * into v_stored;
    perform corpus.forget_class_a(v_id);
    return jsonb_build_object('accepted', false, 'ship_seq', v_stored.ship_seq, 'cohort', v_stored.cohort,
                              'corpus_state', v_stored.corpus_state, 'tombstoned', true);
  end if;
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
    rollup_ran, ship_seq, corpus_state, last_shipped_at, data_class)
  values (
    v_id, (p_run ->> 'run_started_at')::timestamptz, (p_run ->> 'finished_at')::timestamptz,
    v_url, v_host, p_run ->> 'status', coalesce(p_run ->> 'origin', 'unknown'), v_cohort,
    v_ws, p_run -> 'config', p_run -> 'summary', (p_run ->> 'max_pages')::integer,
    (p_run ->> 'pages_crawled')::integer, (p_run ->> 'pages_in_queue')::integer,
    v_build, v_cat, p_run ->> 'formula_version', (p_run ->> 'url_identity_version')::integer,
    (p_run ->> 'stamps_mixed')::boolean, p_run -> 'prior_stamps',
    (p_run ->> 'rollup_ran')::boolean, v_seq, 'open', now(), v_class)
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
    data_class           = excluded.data_class,
    corpus_state         = case when r.ship_seq = excluded.ship_seq then r.corpus_state else 'open' end,
    sealed_at            = case when r.ship_seq = excluded.ship_seq then r.sealed_at end,
    sealed_counts        = case when r.ship_seq = excluded.ship_seq then r.sealed_counts end,
    ship_seq             = excluded.ship_seq,
    last_shipped_at      = now()
  where r.tombstoned_at is null
  returning * into v_stored;
  if not found then
    select * into v_stored from corpus.runs where run_id = v_id;
    return jsonb_build_object('accepted', false, 'ship_seq', v_stored.ship_seq, 'cohort', v_stored.cohort,
                              'corpus_state', v_stored.corpus_state, 'tombstoned', true);
  end if;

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

  perform 1 from corpus.runs r
    where r.run_id in (select distinct (j.row_doc ->> 'run_id')::uuid from unnest(p_rows) as j(row_doc))
    order by r.run_id
    for share;
  if exists (
    select 1 from corpus.runs r
     where r.run_id in (select distinct (j.row_doc ->> 'run_id')::uuid from unnest(p_rows) as j(row_doc))
       and r.tombstoned_at is not null
  ) then
    raise exception 'merge_rows(%): a row names a run a customer deleted (tombstoned)', p_table;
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
                         when attname = 'data_class' then 'coalesce(x.data_class, ''A'')'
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
  v_run corpus.runs;
  v_n   integer;
begin
  select * into v_run from corpus.runs where run_id = p_run_id for share;
  if not found or v_run.run_started_at is null then
    raise exception 'merge_blobs: run % was not upserted', p_run_id;
  end if;
  if v_run.tombstoned_at is not null then
    raise exception 'merge_blobs: run % was deleted by a customer (tombstoned)', p_run_id;
  end if;
  if p_blobs is null or cardinality(p_blobs) = 0 then
    return 0;
  end if;
  insert into corpus.blobs (sha256, kind, raw_length, codec, data, first_run_id, data_class)
  select decode(b ->> 'sha256', 'hex'), b ->> 'kind', (b ->> 'raw_length')::integer,
         coalesce(b ->> 'codec', 'zstd'), decode(b ->> 'data', 'base64'), p_run_id,
         coalesce(b ->> 'data_class', 'A')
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
  v_gsc      jsonb;
  v_mismatch jsonb := '{}'::jsonb;
  v_t        text;
begin
  select * into v_run from corpus.runs where run_id = p_run_id for update;
  if not found or v_run.run_started_at is null then
    return jsonb_build_object('run', 'not shipped');
  end if;
  if v_run.tombstoned_at is not null then
    return jsonb_build_object('tombstoned', v_run.tombstone_reason);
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

  select coalesce(jsonb_object_agg(t, n) filter (where n > 0), '{}'::jsonb) into v_gsc
    from (values
      ('runs',        (select count(*) from corpus.runs        x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('pages',       (select count(*) from corpus.pages       x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('findings',    (select count(*) from corpus.findings    x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('run_reports', (select count(*) from corpus.run_reports x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('extractions', (select count(*) from corpus.extractions x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('searches',    (select count(*) from corpus.searches    x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x))))
    ) as g(t, n);
  if v_gsc <> '{}'::jsonb then
    v_mismatch := v_mismatch || jsonb_build_object('gsc', v_gsc);
  end if;

  if v_mismatch <> '{}'::jsonb then
    return v_mismatch;
  end if;

  update corpus.runs
     set corpus_state = 'sealed', sealed_counts = v_stored, sealed_at = coalesce(sealed_at, now())
   where run_id = p_run_id;
  return to_jsonb('sealed'::text);
end;
$$;

revoke all on all tables in schema corpus from public;
revoke all on all functions in schema corpus from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  execute 'revoke all on all tables in schema corpus from anon, authenticated';
  execute 'revoke all on all functions in schema corpus from anon, authenticated';
end $$;

grant execute on function corpus.tombstone_run(uuid) to corpus_ingest;
