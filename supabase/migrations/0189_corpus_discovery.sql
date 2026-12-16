alter table corpus.pages add column if not exists discovered_via text;

create table if not exists corpus.skipped_urls (
  run_id         uuid not null references corpus.runs (run_id),
  url            text not null,
  reason         text not null,
  via            text,
  referrer       text,
  depth          integer not null,
  data_class     text not null check (data_class in ('P', 'A')),
  run_started_at timestamptz not null,
  ship_seq       bigint not null,
  primary key (run_id, url)
);

alter table corpus.skipped_urls enable row level security;
revoke all on corpus.skipped_urls from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  execute 'revoke all on corpus.skipped_urls from anon, authenticated';
end $$;

update corpus.runs
   set sealed_counts = sealed_counts || '{"skipped_urls": 0}'::jsonb
 where sealed_counts is not null and not (sealed_counts ? 'skipped_urls');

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
    when 'pages'        then 'run_id, url'
    when 'findings'     then 'run_id, finding_key'
    when 'run_reports'  then 'run_id, kind'
    when 'extractions'  then 'run_id, url, name, ordinal'
    when 'searches'     then 'run_id, url, name'
    when 'skipped_urls' then 'run_id, url'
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

create or replace function corpus.seal_run(p_run_id uuid, p_ship_seq bigint, p_expected jsonb)
returns jsonb
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_run      corpus.runs;
  v_expected jsonb;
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

  v_expected := case when p_expected ? 'skipped_urls' then p_expected
                     else p_expected || jsonb_build_object('skipped_urls', 0) end;

  v_stored := jsonb_build_object(
    'pages',        (select count(*) from corpus.pages        where run_id = p_run_id and ship_seq = p_ship_seq),
    'findings',     (select count(*) from corpus.findings     where run_id = p_run_id and ship_seq = p_ship_seq),
    'run_reports',  (select count(*) from corpus.run_reports  where run_id = p_run_id and ship_seq = p_ship_seq),
    'extractions',  (select count(*) from corpus.extractions  where run_id = p_run_id and ship_seq = p_ship_seq),
    'searches',     (select count(*) from corpus.searches     where run_id = p_run_id and ship_seq = p_ship_seq),
    'skipped_urls', (select count(*) from corpus.skipped_urls where run_id = p_run_id and ship_seq = p_ship_seq),
    'blobs',        (select count(distinct s)
                       from corpus.pages p,
                            lateral (values (p.html_sha256), (p.rendered_sha256)) as v(s)
                      where p.run_id = p_run_id and p.ship_seq = p_ship_seq and s is not null));
  v_stale := jsonb_build_object(
    'pages',        (select count(*) from corpus.pages        where run_id = p_run_id and ship_seq <> p_ship_seq),
    'findings',     (select count(*) from corpus.findings     where run_id = p_run_id and ship_seq <> p_ship_seq),
    'run_reports',  (select count(*) from corpus.run_reports  where run_id = p_run_id and ship_seq <> p_ship_seq),
    'extractions',  (select count(*) from corpus.extractions  where run_id = p_run_id and ship_seq <> p_ship_seq),
    'searches',     (select count(*) from corpus.searches     where run_id = p_run_id and ship_seq <> p_ship_seq),
    'skipped_urls', (select count(*) from corpus.skipped_urls where run_id = p_run_id and ship_seq <> p_ship_seq),
    'blobs',        0);

  foreach v_t in array array['pages', 'findings', 'run_reports', 'extractions', 'searches', 'skipped_urls', 'blobs'] loop
    if (v_expected -> v_t) is distinct from (v_stored -> v_t) or (v_stale ->> v_t)::bigint <> 0 then
      v_mismatch := v_mismatch || jsonb_build_object(v_t, jsonb_build_object(
        'expected', v_expected -> v_t, 'stored', v_stored -> v_t, 'stale', v_stale -> v_t));
    end if;
  end loop;

  select coalesce(jsonb_object_agg(t, n) filter (where n > 0), '{}'::jsonb) into v_gsc
    from (values
      ('runs',         (select count(*) from corpus.runs         x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('pages',        (select count(*) from corpus.pages        x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('findings',     (select count(*) from corpus.findings     x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('run_reports',  (select count(*) from corpus.run_reports  x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('extractions',  (select count(*) from corpus.extractions  x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('searches',     (select count(*) from corpus.searches     x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x)))),
      ('skipped_urls', (select count(*) from corpus.skipped_urls x where x.run_id = p_run_id and corpus.carries_gsc(to_jsonb(x))))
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
  v_skipped  integer;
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
  delete from corpus.skipped_urls where run_id = p_run_id and data_class = 'A';
  get diagnostics v_skipped = row_count;
  update corpus.pages set extraction_outcomes = null
   where run_id = p_run_id and extraction_outcomes is not null;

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
                            'extractions', v_extract, 'searches', v_search, 'skipped_urls', v_skipped,
                            'blobs', v_blobs);
end;
$$;

revoke all on function corpus.merge_rows(text, jsonb[]) from public;
revoke all on function corpus.seal_run(uuid, bigint, jsonb) from public;
revoke all on function corpus.forget_class_a(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function corpus.merge_rows(text, jsonb[]) from anon, authenticated';
    execute 'revoke all on function corpus.seal_run(uuid, bigint, jsonb) from anon, authenticated';
    execute 'revoke all on function corpus.forget_class_a(uuid) from anon, authenticated';
  end if;
end $$;
grant execute on function corpus.merge_rows(text, jsonb[])     to corpus_ingest;
grant execute on function corpus.seal_run(uuid, bigint, jsonb) to corpus_ingest;
