grant select (workspace_id, visitor_id, started_at, is_internal, is_visit, likely_bot, converted, crashed, engaged_ms,
  entry_utm_source, entry_utm_campaign, entry_channel_detail, entry_platform, entry_device) on sessions to cvl_shopify;
drop policy if exists cvl_shopify_own on sessions;
create policy cvl_shopify_own on sessions for select to cvl_shopify using (shopify_app.is_shop_workspace(workspace_id));
