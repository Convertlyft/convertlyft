/**
 * Which scopes are REAL, decided in one place for both doors.
 *
 * Ported unchanged in substance from `.archive/web/lib/mcp/scopes.ts`, whose
 * header records the defect it exists for: the RFC 9728 document advertised
 * `changes:write` while the mint form showed the same scope disabled, because
 * one derivation counted routes and tools and the other counted routes only.
 * Two surfaces of one product disagreed about one scope, and an owner
 * following our own discovery document arrived at a page that refused to hand
 * it over.
 *
 * A scope is real when something requires it: an HTTP route in the allowlist,
 * or an MCP tool in the catalogue. Nothing else may add one.
 *
 * NO IMPORTS, deliberately, and this is the half of the port that matters most
 * here. The browser surface (`ApiAccessCard.jsx`) derives the same list from
 * the capability manifest the server publishes; the server derives it from the
 * live catalogue. Different inputs, one rule — which is the only arrangement
 * where the two cannot drift. A copy of the rule in the panel would be the
 * second implementation again, one commit after removing it.
 *
 * THE CATALOGUE IS A PARAMETER, not a constant, for the same reason, and it
 * also decides the ORDER: filtering the catalogue rather than returning the
 * union keeps the published order stable and independent of the order routes
 * and tools happen to be declared in. That string is on the wire in every 401
 * challenge.
 */
export function advertisedScopesFrom<S extends string>(
  catalogue: readonly S[],
  routeScopes: readonly (readonly S[])[],
  toolScopes: readonly (readonly S[])[],
): readonly S[] {
  const required = new Set<S>([...routeScopes.flat(), ...toolScopes.flat()]);
  return catalogue.filter((scope) => required.has(scope));
}
