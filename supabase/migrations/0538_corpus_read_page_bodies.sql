create or replace function corpus.read_page_bodies(p_run_id uuid, p_urls text[])
returns table (url text, html_sha256 bytea, html_data bytea, html_raw_length bigint,
               rendered_sha256 bytea, rendered_data bytea, rendered_raw_length bigint)
language sql
stable
security definer
set search_path = corpus, pg_temp
as $$
  select p.url, p.html_sha256, h.data, h.raw_length::bigint, p.rendered_sha256, r.data, r.raw_length::bigint
    from corpus.pages p
    join corpus.runs run on run.run_id = p.run_id and run.tombstoned_at is null
    left join corpus.blobs h on h.sha256 = p.html_sha256 and h.data_class = 'P'
    left join corpus.blobs r on r.sha256 = p.rendered_sha256 and r.data_class = 'P'
   where p.run_id = p_run_id
     and p.url = any (p_urls)
$$;

revoke all on function corpus.read_page_bodies(uuid, text[]) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function corpus.read_page_bodies(uuid, text[]) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function corpus.read_page_bodies(uuid, text[]) from service_role';
  end if;
end $$;
grant execute on function corpus.read_page_bodies(uuid, text[]) to corpus_ingest;
