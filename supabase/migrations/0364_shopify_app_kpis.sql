grant select on events_v2 to cvl_shopify;
grant select on stages to cvl_shopify;
drop policy if exists cvl_shopify_own on stages;
create policy cvl_shopify_own on stages for select to cvl_shopify using (shopify_app.funnel_is_shopify(funnel_id));
