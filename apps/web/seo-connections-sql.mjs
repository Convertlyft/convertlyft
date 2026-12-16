// The SEO service's connections read, moved out of seo-sql.mjs whole and
// unchanged when S27 (change alerts) needed a line there and the file sat at
// the 500-line ceiling seo-money-boundary.test.ts holds every seo-*.mjs to.
// seo-sql.mjs re-exports it, so every importer reads it where it always did.
//
// Which of this workspace's Google connections exist, so the SEO tab can ask
// "do we have Search Console for this site?" before it tries to render it.
//
// This is a read of OUR OWN table, not a liveness probe: a row says the owner
// connected the account and what asset they picked, and `lastOkAt` says when a
// call through it last succeeded. Both travel, because "connected in March,
// never worked since" is a different state from "connected and answering", and
// only one of them means the numbers on the page are current.
//
// No token, no secret, no account id: the Pipedream account id is custody
// metadata and has no business reaching a browser. The asset ref DOES travel —
// it is the GSC property URL the owner chose and needs to see, since picking
// the wrong one (domain vs URL-prefix) is the usual cause of an empty report.
export const SEO_CONNECTIONS_SQL = `
select json_build_object(
  'siteUrl', (select site_url from workspaces where id = $1),
  'connections', (
    select coalesce(json_agg(json_build_object(
        'provider', provider, 'status', status, 'custody', custody,
        'assetRef', asset_ref, 'assetLabel', asset_label,
        'connectedAt', connected_at, 'lastOkAt', last_ok_at,
        'revokeRequestedAt', revoke_requested_at) order by provider), '[]'::json)
    from connections where workspace_id = $1)
) blob
`;
