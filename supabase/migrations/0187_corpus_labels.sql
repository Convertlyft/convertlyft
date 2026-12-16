do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'corpus.labels'::regclass and conname = 'labels_body_sha256_fkey') then
    alter table corpus.labels
      add constraint labels_body_sha256_fkey foreign key (body_sha256) references corpus.blobs (sha256)
      on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'corpus.labels'::regclass and conname = 'labels_error_locus_check') then
    alter table corpus.labels
      add constraint labels_error_locus_check
      check (error_locus is null or error_locus in ('detector', 'fetch', 'policy', 'none'));
  end if;
  if exists (select 1 from pg_constraint
              where conrelid = 'corpus.labels'::regclass and conname = 'labels_supersedes_fkey' and confdeltype <> 'n') then
    alter table corpus.labels drop constraint labels_supersedes_fkey;
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'corpus.labels'::regclass and conname = 'labels_supersedes_fkey') then
    alter table corpus.labels
      add constraint labels_supersedes_fkey foreign key (supersedes) references corpus.labels (label_id)
      on delete set null;
  end if;
end $$;

create index if not exists corpus_labels_body_sha256_idx on corpus.labels (body_sha256);

create or replace function corpus.write_labels(p_labels jsonb[])
returns integer
language plpgsql
security definer
set search_path = corpus, pg_temp
as $$
declare
  v_unknown text;
  v_missing text;
  v_n       integer;
begin
  if p_labels is null or cardinality(p_labels) = 0 then
    return 0;
  end if;

  select string_agg(distinct k, ', ') into v_unknown
    from unnest(p_labels) as j(doc), jsonb_object_keys(j.doc) as k
   where k <> all (array[
     'label_id', 'body_sha256', 'url', 'issue_id', 'truth', 'because', 'error_locus', 'scope', 'adjudicator',
     'channel', 'sampling_reason', 'inclusion_prob', 'rubric_version', 'spec_revision', 'supersedes']);
  if v_unknown is not null then
    raise exception 'write_labels: unknown key(s) %', v_unknown;
  end if;

  if exists (select 1 from unnest(p_labels) as j(doc) where j.doc ->> 'label_id' is null) then
    raise exception 'write_labels: every label needs the label_id its writer derived, so writing it twice stores it once';
  end if;

  if exists (select 1 from unnest(p_labels) as j(doc)
              where coalesce(j.doc ->> 'channel', '') not in ('owner', 'staff', 'field-trial')) then
    raise exception 'write_labels: a label comes from owner, staff or field-trial; a customer flag is a separate channel and never becomes a label here';
  end if;

  select string_agg(distinct j.doc ->> 'body_sha256', ', ') into v_missing
    from unnest(p_labels) as j(doc)
   where j.doc ->> 'body_sha256' is not null
     and not exists (select 1 from corpus.blobs b where b.sha256 = decode(j.doc ->> 'body_sha256', 'hex'));
  if v_missing is not null then
    raise exception 'write_labels: an anchored label names a body the corpus does not hold: %', v_missing;
  end if;

  insert into corpus.labels (
    label_id, body_sha256, url, issue_id, truth, because, error_locus, scope, adjudicator, channel,
    sampling_reason, inclusion_prob, rubric_version, spec_revision, supersedes)
  select (d ->> 'label_id')::uuid, decode(d ->> 'body_sha256', 'hex'), d ->> 'url', d ->> 'issue_id', d ->> 'truth',
         d ->> 'because', d ->> 'error_locus', d ->> 'scope', d ->> 'adjudicator', d ->> 'channel',
         d ->> 'sampling_reason', (d ->> 'inclusion_prob')::double precision, d ->> 'rubric_version',
         d ->> 'spec_revision', (d ->> 'supersedes')::uuid
    from unnest(p_labels) as j(d)
  on conflict (label_id) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'corpus_labeler') then
    create role corpus_labeler login;
  end if;
end $$;

revoke all on function corpus.write_labels(jsonb[]) from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  execute 'revoke all on function corpus.write_labels(jsonb[]) from anon, authenticated';
end $$;

grant usage on schema corpus to corpus_labeler;
grant execute on function corpus.write_labels(jsonb[]) to corpus_labeler;
