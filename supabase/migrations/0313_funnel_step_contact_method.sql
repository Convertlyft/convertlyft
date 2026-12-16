alter table funnel_steps add column if not exists method text null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_method_check') then
    alter table funnel_steps add constraint funnel_steps_method_check
      check (method is null
             or (event_key = 'contact_click' and method in ('whatsapp', 'tel', 'mailto', 'sms', 'messenger')));
  end if;
end $$;
