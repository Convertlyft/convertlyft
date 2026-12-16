alter table form_purposes drop constraint if exists form_purposes_purpose_check;
alter table form_purposes add constraint form_purposes_purpose_check check (purpose in
  ('newsletter', 'lead', 'contact', 'signup', 'login', 'checkout', 'search', 'cart', 'filter', 'picker', 'calculator', 'other'));

alter table form_purposes add column if not exists source text not null default 'crawl';
alter table form_purposes drop constraint if exists form_purposes_source_check;
alter table form_purposes add constraint form_purposes_source_check check (source in ('crawl', 'tag'));
alter table form_purposes add column if not exists tag_sig text;
alter table form_purposes drop constraint if exists form_purposes_tag_sig_check;
alter table form_purposes add constraint form_purposes_tag_sig_check check (tag_sig ~ '^[0-9a-f]{8}$');
alter table form_purposes add column if not exists descriptor jsonb;
create unique index if not exists form_purposes_tag_sig on form_purposes (workspace_id, tag_sig) where tag_sig is not null;

comment on column form_purposes.source is 'crawl: found by a site crawl (0327); tag: first seen by the tag (0351).';
comment on column form_purposes.tag_sig is 'The tag''s fingerprint of the form''s markup (properties.form_sig); events match by it first (0351).';
comment on column form_purposes.descriptor is 'The tag''s scrubbed description of the form: action path, id/class words, type:name:autocomplete per field, button words. Never a value (0351).';

update form_purposes
   set purpose = 'cart', rules_purpose = 'cart', updated_at = now()
 where cart_add and purpose = 'checkout' and set_by = 'system';

