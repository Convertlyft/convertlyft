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
                            'extractions', v_extract, 'searches', v_search, 'blobs', v_blobs);
end;
$$;

update corpus.pages p
   set extraction_outcomes = null
  from corpus.runs r
 where r.run_id = p.run_id and r.tombstoned_at is not null and p.extraction_outcomes is not null;

revoke all on function corpus.forget_class_a(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function corpus.forget_class_a(uuid) from anon, authenticated';
  end if;
end $$;
