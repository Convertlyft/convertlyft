// CONNECTED APPS — which of a workspace's credentials are AI apps connected by
// pressing Allow on the consent screen (Agent Surface S3, decisions doc §3b F7).
//
// The OAuth door mints an ordinary token and names it "<app> (connected app)"
// (apps/mcp-server/lib/oauth/token.ts). That marker is the only thing that
// tells the two kinds apart, so it is copied here from packages/db
// api-tokens.ts CONNECTED_APP_SUFFIX (the browser bundle cannot import that
// module) and pinned equal by apps/web/tests/connected-apps.test.ts.

export const CONNECTED_APP_SUFFIX = ' (connected app)';

/**
 * The live connected-app tokens, newest use first, each named without the marker.
 * @param {any[]} tokens  GET /api/tokens rows
 */
export function connectedApps(tokens) {
  return (tokens ?? [])
    .filter((t) => !t.revoked_at && String(t.name ?? '').endsWith(CONNECTED_APP_SUFFIX))
    .map((t) => ({
      id: t.id,
      name: t.name,
      app: t.name.slice(0, -CONNECTED_APP_SUFFIX.length),
      scopes: t.scopes ?? [],
      created_at: t.created_at,
      last_used_at: t.last_used_at ?? null,
      expires_at: t.expires_at ?? null,
    }))
    .sort((a, b) => Date.parse(b.last_used_at ?? b.created_at ?? 0) - Date.parse(a.last_used_at ?? a.created_at ?? 0));
}
