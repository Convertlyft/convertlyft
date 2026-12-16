/**
 * CVL-308 — which scopes are REAL, decided in one place for both surfaces.
 *
 * A scope is real when something requires it: an HTTP route in `PAT_ROUTES`, or
 * an MCP tool in the registry. That rule had two implementations and they
 * disagreed the moment CVL-285 fixed one of them:
 *
 *   the door      `ADVERTISED_SCOPES` — routes AND tools — advertised
 *                 `changes:write`, correctly, from the 08:37:50Z deploy
 *   the mint form `OFFERED` — routes only — showed the same scope disabled,
 *                 under the sentence "Nothing accepts them yet"
 *
 * Three deployed tools accept it. Two surfaces of one product disagreed about
 * one scope on one deployment, and an owner following our own RFC 9728
 * document arrived at a page that refused to hand it over.
 *
 * WHY THIS FILE EXISTS AND IS EMPTY OF IMPORTS. The mint form is a `'use
 * client'` component, and so is the page above it, so the whole route is
 * client. `resource.ts` cannot be imported there: it reaches `./registry`,
 * which reaches the composers, `report-scope` and `check-claim` — server code,
 * in the client bundle, which is exactly what CVL-210 added `next build` to CI
 * to catch. Copying the rule into the panel instead would be the second
 * implementation again, one commit after removing it.
 *
 * So the RULE lives here with no imports at all, and each side passes its own
 * inputs: the server passes `API_SCOPES` and the live registry, the client
 * passes what the deployment's own capability manifest publishes. The inputs
 * differ; the derivation cannot.
 *
 * THE CATALOGUE IS A PARAMETER, not a constant, for the same reason — it comes
 * from `@convertlyft/db` on the server and from the manifest in the browser. It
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

/**
 * Backlog #85 — a scope a token also holds by holding a wider one. Only the
 * pairs listed: `changes:write` covers `changes:read`, so a token minted for
 * writes before `cvl_change_preview` moved to the read scope still previews.
 * Not a general "write implies read" — `issues:write` is not an issues read.
 */
export const IMPLIED_BY: Readonly<Record<string, readonly string[]>> = {
  'changes:read': ['changes:write'],
};

/** Whether `held` covers `scope`, directly or through `IMPLIED_BY`. */
export function holdsScope(held: readonly string[], scope: string): boolean {
  return held.includes(scope) || (IMPLIED_BY[scope] ?? []).some((wider) => held.includes(wider));
}
