set lock_timeout = '3s';
set statement_timeout = '60s';

alter table page_types
  drop constraint if exists page_types_type_check,
  add constraint page_types_type_check check (type in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other')),
  drop constraint if exists page_types_candidates_check,
  add constraint page_types_candidates_check check (candidates is null or (cardinality(candidates) = 2 and candidates <@ array[
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other']));

alter table page_type_eval_pages
  drop constraint if exists page_type_eval_pages_label_a_check,
  add constraint page_type_eval_pages_label_a_check check (label_a in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other')),
  drop constraint if exists page_type_eval_pages_label_b_check,
  add constraint page_type_eval_pages_label_b_check check (label_b in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other')),
  drop constraint if exists page_type_eval_pages_label_owner_check,
  add constraint page_type_eval_pages_label_owner_check check (label_owner in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other'));

alter table page_type_rules
  drop constraint if exists page_type_rules_type_check,
  add constraint page_type_rules_type_check check (type in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other'));

alter table page_type_custom
  drop constraint if exists page_type_custom_parent_check,
  add constraint page_type_custom_parent_check check (parent in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other'));

alter table funnel_steps
  drop constraint if exists funnel_steps_page_type_check,
  add constraint funnel_steps_page_type_check check (page_type is null
    or (event_key = 'pageview' and path_contains is null and or_event_keys is null
        and page_type in (
    'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
    'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other')));

create or replace function public.cvl_page_type_by_url(path_key text, shopify boolean) returns text
language plpgsql immutable parallel safe
set search_path = pg_catalog
as $$
declare
  segs text[];
  n int;
  a text;
  z text;
  w text;
begin
  if path_key is null then
    return null;
  end if;
  segs := array_remove(string_to_array(split_part(path_key, '#', 1), '/'), '');
  if coalesce(array_length(segs, 1), 0) > 0 and segs[1] ~ '^[a-z]{2}([-_][a-z0-9]{2,4})?$' then
    segs := segs[2:];
  end if;
  n := coalesce(array_length(segs, 1), 0);
  if n = 0 then
    return 'home';
  end if;
  a := segs[1];
  z := segs[n];

  if shopify then
    if n = 1 and a = 'cart' then return 'cart'; end if;
    if n = 1 and a = 'thank_you' then return 'thank_you'; end if;
    if n = 1 and a = 'search' then return 'search'; end if;
    if 'checkouts' = any (segs) then
      return case when z = 'thank_you' then 'thank_you' else 'checkout' end;
    end if;
    if a = 'products' and n = 2 then return 'product'; end if;
    if a = 'collections' and n = 4 and segs[3] = 'products' then return 'product'; end if;
    if a = 'collections' and n in (1, 2) then return 'category_listing'; end if;
    if a = 'blogs' and n = 2 then return 'blog_index'; end if;
    if a = 'blogs' and n = 3 then return 'blog_post'; end if;
    if a = 'policies' and n = 2 then return 'legal'; end if;
  end if;

  w := replace(z, '_', '-');
  w := case
    when w in ('pricing', 'plans', 'fees', 'الأسعار', 'أسعار', 'رسوم') then 'pricing'
    when w in ('signup', 'sign-up', 'start', 'register', 'تسجيل') then 'signup'
    when w in ('contact', 'contact-us', 'اتصل', 'اتصل-بنا', 'تواصل', 'تواصل-معنا') then 'contact'
    when w in ('about', 'about-us', 'team', 'من-نحن') then 'about'
    when w in ('book', 'booking', 'appointment', 'حجز', 'موعد') then 'booking'
    when w in ('terms', 'privacy', 'policy', 'refund', 'dpa', 'subprocessors', 'sub-processors', 'cookies', 'الشروط', 'الخصوصية') then 'legal'
    when w = 'blog' then 'blog_index'
    when w in ('services', 'خدمات', 'الخدمات') then 'service'
    when w = 'cart' then 'cart'
    when w = 'checkout' then 'checkout'
    when w in ('thank-you', 'thanks') then 'thank_you'
    when w = 'search' and n = 1 then 'search'
  end;
  if w is not null then
    return w;
  end if;
  if n > 1 and a = 'blog' then return 'blog_post'; end if;
  if n > 1 and a in ('services', 'خدمات', 'الخدمات') then return 'service'; end if;
  w := replace(a, '_', '-');
  w := case
    when w in ('pricing', 'plans', 'fees', 'الأسعار', 'أسعار', 'رسوم') then 'pricing'
    when w in ('signup', 'sign-up', 'start', 'register', 'تسجيل') then 'signup'
    when w in ('contact', 'contact-us', 'اتصل', 'اتصل-بنا', 'تواصل', 'تواصل-معنا') then 'contact'
    when w in ('about', 'about-us', 'team', 'من-نحن') then 'about'
    when w in ('book', 'booking', 'appointment', 'حجز', 'موعد') then 'booking'
    when w in ('terms', 'privacy', 'policy', 'refund', 'dpa', 'subprocessors', 'sub-processors', 'cookies', 'الشروط', 'الخصوصية') then 'legal'
    when w = 'blog' then 'blog_index'
    when w in ('services', 'خدمات', 'الخدمات') then 'service'
    when w = 'cart' then 'cart'
    when w = 'checkout' then 'checkout'
    when w in ('thank-you', 'thanks') then 'thank_you'
    when w = 'search' then 'search'
  end;
  if w is not null then
    return w;
  end if;

  if a = 'products' and n >= 2 then return 'product'; end if;
  if a = 'collections' and n = 4 and segs[3] = 'products' then return 'product'; end if;
  if a = 'collections' and n >= 2 then return 'category_listing'; end if;
  if a = 'blogs' and n >= 2 then return 'blog_post'; end if;
  if a = 'checkouts' then return 'checkout'; end if;
  return null;
end $$;

revoke execute on function public.cvl_page_type_by_url(text, boolean) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_page_type_by_url(text, boolean) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_page_type_by_url(text, boolean) to cvl_dashboard;
  end if;
end $$;
