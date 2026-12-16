// The API and MCP card's logic — pure, no fetch, no JSX, so the scope
// grouping, the connect lines and the example call are vitest-seamed
// (apps/web/tests/api-access-logic.test.ts). The component stays mechanical.
//
// EVERYTHING HERE IS DERIVED FROM THE CAPABILITY MANIFEST the server publishes
// at /api/public/capabilities. Nothing about scopes, endpoints, tools or the
// MCP URL is written down twice. That rule is the whole reason this file
// exists: the archive shipped a defect where the discovery document advertised
// a scope the mint form showed as disabled, because one list was derived and
// the other was typed in. An owner following our own document arrived at a
// page that refused to hand it over.

// The credential door (apps/mcp-server). Local dev talks to the loopback
// listener; a staging build passes VITE_MCP_BASE='' so calls stay same-origin.
export const MCP_BASE = import.meta.env.VITE_MCP_BASE ?? 'http://127.0.0.1:8790';

/**
 * The scopes to offer, grouped for a person rather than for a parser.
 *
 * ONLY what the manifest says is advertised. A scope in the token vocabulary
 * that no route and no tool requires is NOT offered, because minting it
 * produces a credential that refuses every call — which is exactly the trap
 * the archive fell into from the other direction.
 */
export function offeredScopes(manifest) {
  const advertised = manifest?.scopes?.advertised ?? [];
  const writes = new Set(manifest?.scopes?.writes ?? []);
  return advertised.map((scope) => ({
    scope,
    writes: writes.has(scope),
    what: whatScopeReads(scope, manifest),
  }));
}

/**
 * Plain language for one scope, built from the endpoints that demand it.
 *
 * Derived rather than written out, so a new endpoint changes this sentence
 * without anybody editing it. Falls back to the scope name when nothing
 * demands it, which cannot happen while `offeredScopes` filters on the
 * advertised list — but a fallback that says the scope name is better than one
 * that says undefined.
 */
export function whatScopeReads(scope, manifest) {
  const reads = (manifest?.endpoints?.read ?? []).filter((e) => e.scopes?.includes(scope));
  const writes = (manifest?.endpoints?.write ?? []).filter((e) => e.scopes?.includes(scope));
  const tools = (manifest?.tools ?? []).filter((t) => t.scopes?.includes(scope));
  if (reads.length === 0 && writes.length === 0) {
    return writes.length > 0 || tools.length > 0
      ? `Needed by ${tools.length} tool${tools.length === 1 ? '' : 's'}.`
      : scope;
  }
  const first = reads[0] ?? writes[0];
  const more = reads.length + writes.length - 1;
  return more > 0 ? `${first.what} And ${more} more.` : first.what;
}

/**
 * The example call for the scopes actually ticked, chosen from the manifest.
 *
 * Null when nothing published is reachable with those scopes — the honest
 * answer, and better than printing a line that would 403. Routes demanding no
 * scope are skipped: one of them matches every possible tick-set including the
 * empty one, so it would always win and never show the owner a line that reads
 * their own data.
 */
export function exampleFor(manifest, held) {
  const routes = manifest?.endpoints?.read ?? [];
  return (
    routes.find(
      (r) => (r.scopes ?? []).length > 0 && r.scopes.every((s) => held.includes(s)),
    ) ?? null
  );
}

/** The last 30 days as a plain date, for the example call. */
export function defaultFrom(now = new Date()) {
  return new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The copyable curl line.
 *
 * `from` IS PART OF THE EXAMPLE, not decoration. An omitted `from` means all
 * time, so a check written from a line without it compares against lifetime
 * numbers and reads green forever. A route that takes no range gets no `from`,
 * because inventing a parameter it ignores teaches the opposite lesson.
 */
export function curlFor(origin, route, token, from = defaultFrom()) {
  if (!route) return null;
  const query = route.window === 'none' ? '' : `?from=${from}`;
  return `curl -s "${origin}${route.path}${query}" \\\n  -H "Authorization: Bearer ${token}"`;
}

/**
 * THE PER-CLIENT SETUP BLOCKS ARE GONE, and this note exists so the next
 * reader does not put them back believing they were an oversight.
 *
 * This module used to build three copy-paste config blocks — one shell command
 * for one coding assistant, one TOML file for another, and one generic JSON
 * object — and the card rendered them under a "Connect an assistant" tab. The
 * owner asked for that material dropped (2026-08-25). It is deleted rather
 * than hidden behind a flag, because a hidden panel is a panel somebody
 * re-enables.
 *
 * WHAT SURVIVES IT, deliberately: the MCP endpoint, its transport, its session
 * model and its authentication are still published — by `api-reference.js`,
 * off the same manifest — because those are facts about the server rather than
 * setup instructions for somebody else's tool. Describing the door is not the
 * same as pasting the key into three clients.
 */

/** Days until a token stops working, or null when it already has. */
export function daysLeft(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - now.getTime();
  return ms <= 0 ? null : Math.ceil(ms / 86_400_000);
}

/**
 * How a token row should read: live, expired, or revoked.
 *
 * Revoked WINS over expired. A token that was revoked and then aged out is
 * still a token somebody deliberately killed, and reporting it as merely
 * expired loses the fact that a person acted.
 */
export function tokenState(row, now = new Date()) {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'live';
}

/* ------------------------------------------------------------------------- *
 * The document production actually publishes
 * ------------------------------------------------------------------------- */

/**
 * Lift the PUBLISHED manifest into the shape every derivation above reads.
 *
 * Two shapes exist. `apps/mcp-server` publishes `scopes.advertised`,
 * `scopes.writes`, `endpoints.read` / `endpoints.write` and `tools[]` — the
 * shape this file and `api-reference.js` were written against, and the shape
 * their tests feed them. Production, which runs no mcp-server (DESIGN.md §10),
 * serves the ARCHIVED route: a flat `scopes[]` vocabulary, a flat GET
 * `endpoints[]`, `writes.endpoints[]` + `writes.scopes[]`, and the tools under
 * `mcp.tools[]`. Measured on convertlyft.example 2026-09-03: fed the published
 * document as-is, the mint form offered no scopes and the reference said
 * "this server does not do it" beside 21 endpoints and 41 tools.
 *
 * ONE lift, at the fetch site, rather than a second reading in every
 * derivation. The newer shape passes through untouched (it is the identity
 * there — `published-manifest.test.ts` pins that), so the day production
 * serves the mcp-server document nothing here needs to change.
 *
 * ADVERTISED IS DERIVED, NOT COPIED. The archived `scopes[]` is the whole token
 * vocabulary; this file's header records why offering a scope nothing demands
 * mints a credential that refuses every call. So the advertised list is the
 * vocabulary filtered to what some endpoint or tool actually asks for, in the
 * published order.
 */
export function publishedManifest(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const archived = Array.isArray(raw.scopes) || Array.isArray(raw.endpoints);
  if (!archived) return raw;
  const reads = Array.isArray(raw.endpoints) ? raw.endpoints : (raw.endpoints?.read ?? []);
  const writes = raw.writes?.endpoints ?? raw.endpoints?.write ?? [];
  const tools = raw.tools ?? raw.mcp?.tools ?? [];
  const demanded = new Set([...reads, ...writes, ...tools].flatMap((x) => x?.scopes ?? []));
  const vocabulary = Array.isArray(raw.scopes) ? raw.scopes : (raw.scopes?.advertised ?? []);
  return {
    ...raw,
    scopes: {
      advertised: vocabulary.filter((s) => demanded.has(s)),
      writes: raw.writes?.scopes ?? raw.scopes?.writes ?? [],
    },
    endpoints: { read: reads, write: writes },
    tools,
  };
}
