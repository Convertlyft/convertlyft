set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table form_purposes add column if not exists shape_sig text;
alter table form_purposes add column if not exists also_sigs text[] not null default '{}';
alter table form_purposes drop constraint if exists form_purposes_shape_sig_check;
alter table form_purposes add constraint form_purposes_shape_sig_check check (shape_sig ~ '^[0-9a-f]{32}$');
create unique index if not exists form_purposes_shape_sig on form_purposes (workspace_id, shape_sig) where shape_sig is not null;

comment on column form_purposes.shape_sig is 'The form''s shape: md5 of the tag''s description without its button words (tag-forms.ts formShapeSig). One row per shape per site.';
comment on column form_purposes.also_sigs is 'Other fingerprints the tag sent for this same shape (other button words: another language). Events match tag_sig or these.';

grant select (also_sigs) on table public.form_purposes to cvl_ingest;

with r as (
  select fp.workspace_id, fp.fingerprint, fp.tag_sig, fp.also_sigs, fp.undo_row, fp.undo_set_by_user, fp.updated_at, fp.created_at,
         fp.status, fp.purpose, x.shape
    from form_purposes fp
    cross join lateral (select md5(concat_ws(E'\x1e', coalesce(fp.descriptor->>'a', ''), coalesce(fp.descriptor->>'h', ''), coalesce(fp.descriptor->>'m', ''),
           (select coalesce(string_agg(e.v, E'\x1f' order by e.o), '') from jsonb_array_elements_text(
              case when jsonb_typeof(fp.descriptor->'w') = 'array' then fp.descriptor->'w' else '[]'::jsonb end) with ordinality as e(v, o)),
           (select coalesce(string_agg(e.v, E'\x1f' order by e.o), '') from jsonb_array_elements_text(
              case when jsonb_typeof(fp.descriptor->'f') = 'array' then fp.descriptor->'f' else '[]'::jsonb end) with ordinality as e(v, o)))) as shape) x
   where fp.source = 'tag' and fp.tag_sig is not null and fp.descriptor ? 'bits'),
s as (
  select r.*, row_number() over (partition by r.workspace_id, r.shape
           order by case r.status when 'confirmed' then 3 when 'estimated' then 2 when 'needs_you' then 1 else 0 end desc,
                    r.updated_at desc, r.created_at, r.fingerprint) as rn
    from r
   where (r.workspace_id, r.shape) not in (select c.workspace_id, c.shape from r c where c.status = 'confirmed'
                                            group by 1, 2 having count(distinct c.purpose) > 1)),
gone as (
  delete from form_purposes fp using s
   where s.rn > 1 and fp.workspace_id = s.workspace_id and fp.fingerprint = s.fingerprint
  returning 1),
kept as (
  select w.workspace_id, w.fingerprint,
         (select coalesce(array_agg(distinct q.sig order by q.sig), '{}')
            from s l cross join lateral unnest(array_append(l.also_sigs, l.tag_sig)) q(sig)
           where l.workspace_id = w.workspace_id and l.shape = w.shape and q.sig <> w.tag_sig) as sigs,
         u.undo_row, u.undo_set_by_user
    from s w
    left join lateral (select l.undo_row, l.undo_set_by_user from s l
                        where l.workspace_id = w.workspace_id and l.shape = w.shape and l.rn > 1 and l.undo_row is not null
                        order by l.updated_at desc, l.fingerprint limit 1) u on true
   where w.rn = 1)
update form_purposes fp
   set also_sigs = k.sigs,
       undo_set_by_user = case when fp.undo_row is null then k.undo_set_by_user else fp.undo_set_by_user end,
       undo_row = coalesce(fp.undo_row, k.undo_row)
  from kept k
 where fp.workspace_id = k.workspace_id and fp.fingerprint = k.fingerprint
   and (fp.also_sigs is distinct from k.sigs or (fp.undo_row is null and k.undo_row is not null));

with r as (
  select fp.workspace_id, fp.fingerprint, fp.shape_sig, fp.updated_at, fp.created_at, fp.status, fp.purpose, x.shape
    from form_purposes fp
    cross join lateral (select md5(concat_ws(E'\x1e', coalesce(fp.descriptor->>'a', ''), coalesce(fp.descriptor->>'h', ''), coalesce(fp.descriptor->>'m', ''),
           (select coalesce(string_agg(e.v, E'\x1f' order by e.o), '') from jsonb_array_elements_text(
              case when jsonb_typeof(fp.descriptor->'w') = 'array' then fp.descriptor->'w' else '[]'::jsonb end) with ordinality as e(v, o)),
           (select coalesce(string_agg(e.v, E'\x1f' order by e.o), '') from jsonb_array_elements_text(
              case when jsonb_typeof(fp.descriptor->'f') = 'array' then fp.descriptor->'f' else '[]'::jsonb end) with ordinality as e(v, o)))) as shape) x
   where fp.source = 'tag' and fp.tag_sig is not null and fp.descriptor ? 'bits'),
s as (
  select r.*, row_number() over (partition by r.workspace_id, r.shape
           order by (r.shape_sig is not null) desc, case r.status when 'confirmed' then 3 when 'estimated' then 2 when 'needs_you' then 1 else 0 end desc,
                    r.updated_at desc, r.created_at, r.fingerprint) as rn
    from r
   where (r.workspace_id, r.shape) not in (select c.workspace_id, c.shape from r c where c.status = 'confirmed'
                                            group by 1, 2 having count(distinct c.purpose) > 1))
update form_purposes fp set shape_sig = s.shape
  from s
 where s.rn = 1 and fp.workspace_id = s.workspace_id and fp.fingerprint = s.fingerprint and fp.shape_sig is distinct from s.shape;

update form_purposes
   set status = 'estimated', purpose = 'other', candidates = null, facts = '{"other": []}'::jsonb, updated_at = now()
 where status = 'needs_you' and purpose is null and set_by = 'system' and rules_purpose is null and asked_purpose = 'other'
   and candidates = array['other'];
update form_purposes
   set system_reading = jsonb_build_object('status', 'estimated', 'purpose', 'other', 'candidates', null, 'not_sorted_reason', null)
 where status = 'confirmed' and rules_purpose is null and asked_purpose = 'other'
   and system_reading->>'status' = 'needs_you' and system_reading->'candidates' = '["other"]'::jsonb;
