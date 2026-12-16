// The API and MCP REFERENCE — pure, no fetch, no JSX, so the grouping, the
// counts, the search and the authentication example are vitest-seamed
// (apps/web/tests/api-reference.test.ts). The component stays mechanical.
//
// EVERYTHING HERE IS DERIVED FROM THE CAPABILITY MANIFEST the server publishes
// at /api/public/capabilities, for the reason `api-access-logic.js` states at
// length: a list typed in here is the second copy that disagrees with the
// server within a week.
//
// SHAPE TAKEN FROM Linear, Sentry and PostHog, read 2026-08-25. What all three
// do and this file follows:
//
//   - The landing surface is a CONTRACT page — base URL, authentication,
//     limits — and the capability index sits below it, never above it.
//     (docs.sentry.io/api, posthog.com/docs/api. Linear leads with the
//     endpoint and auth and never prints an index at all.)
//   - Scopes belong INSIDE the entry that demands them, between what it does
//     and the example, not on a page of their own. (Sentry and PostHog both.)
//   - A collapsed section states how much is inside it. PostHog heads each one
//     "Actions (5 tools)", so a closed section still says whether opening it
//     is worth the click. That is the whole answer to a memory pair that was
//     the fourteenth row of a fourteen-row table.
//
// What was deliberately NOT taken, and why each one is refused rather than
// merely unbuilt:
//
//   - A page generated from a hand-written schema document. `capabilities.ts`
//     states at its head that this product has no such document, and that the
//     absence is a decision: a second description of the server, written by
//     hand, goes stale the first time somebody adds a route and forgets it.
//     Generating one here to render from would reintroduce exactly that.
//   - A "try it" request runner. None of the three ships one either, so
//     skipping it costs nothing.
//   - Per-language example tabs. PostHog generates those from a spec; keeping
//     N languages by hand across M calls is a trap.
//   - An indexed search product. `filterGroups` below is the substitute, and
//     it is a substring match over a manifest the page already holds.
import { curlFor } from './api-access-logic';

const full = (n) => n.toLocaleString('en-US');
const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * Which of the three things happened — never a blank.
 *
 * The old surface returned null for a missing manifest, so an owner who opened
 * the page before the server was up got a heading with nothing under it. A
 * blank reads as "there is nothing here", which is a claim about the product
 * rather than about the fetch.
 */
export function referenceState(manifest, failed) {
  if (manifest) return 'ready';
  return failed ? 'unavailable' : 'loading';
}

/** The scope family a thing belongs to: `memory:write` → `memory`. */
function family(scopes) {
  const first = (scopes ?? [])[0];
  return first ? String(first).split(':')[0] : '';
}

const sameScopes = (a, b) => {
  const x = [...(a ?? [])].sort();
  const y = [...(b ?? [])].sort();
  return x.length === y.length && x.every((s, i) => s === y[i]);
};

/**
 * The reference, grouped so that a tool and the endpoint it mirrors are ONE
 * row rather than two tables a reader has to join by eye.
 *
 * Every tool but `cvl_whoami` publishes a `mirrors` path, so the join is a
 * fact the manifest already carries. Pairing on it is what keeps `cvl_kpi`
 * beside `GET /api/reports/kpi` — and it is why no ordering difference between
 * the two scope lists can separate them: the pair is one entry before anything
 * is grouped.
 *
 * ENDPOINTS ARE ASSIGNED TO AT MOST ONE TOOL. `cvl_recall` and `cvl_remember`
 * both mirror `/api/memory`; they differ by method and by scope, so the
 * endpoint whose scopes match goes to the tool that demands them. Matching on
 * path alone would hand both calls to both tools and print each one twice.
 *
 * ORDER IS THE PUBLISHED TOOL ORDER. `catalogue.ts` says that array's order is
 * a contract, and it already puts `cvl_recall` third — so deriving the section
 * order from it is enough, and inventing a ranking on top would be a second
 * opinion about importance that nothing on the server holds.
 */
export function capabilityGroups(manifest) {
  const tools = manifest?.tools ?? [];
  const routes = [
    ...(manifest?.endpoints?.read ?? []),
    ...(manifest?.endpoints?.write ?? []),
  ];

  // Assign each endpoint to the tool that mirrors it, scopes first.
  const claimed = new Map(); // tool name -> endpoints
  const orphans = [];
  for (const route of routes) {
    const candidates = tools.filter((t) => t.mirrors && t.mirrors === route.path);
    const owner =
      candidates.find((t) => sameScopes(t.scopes, route.scopes)) ?? candidates[0] ?? null;
    if (!owner) {
      orphans.push(route);
      continue;
    }
    claimed.set(owner.name, [...(claimed.get(owner.name) ?? []), route]);
  }

  const entries = [
    ...tools.map((tool) => {
      const endpoints = claimed.get(tool.name) ?? [];
      const scopes = tool.scopes ?? [];
      return {
        key: tool.name,
        tool,
        endpoints,
        scopes,
        writes: (manifest?.scopes?.writes ?? []).some((s) => scopes.includes(s)),
      };
    }),
    ...orphans.map((route) => ({
      key: `${route.method} ${route.path}`,
      tool: null,
      endpoints: [route],
      scopes: route.scopes ?? [],
      writes: (manifest?.scopes?.writes ?? []).some((s) => (route.scopes ?? []).includes(s)),
    })),
  ];

  const order = [];
  const byKey = new Map();
  for (const entry of entries) {
    const key = family(entry.scopes) || 'open';
    if (!byKey.has(key)) {
      order.push(key);
      byKey.set(key, []);
    }
    byKey.get(key).push(entry);
  }
  return order.map((key) => counted(key, byKey.get(key)));
}

/**
 * The counts a group heading states, with a zero left out: ' · 3 tools', not
 * '3 tools, 0 calls'. The zero read as if something were missing beside groups
 * that do have calls (Developer redesign, app audit 2026-09-30).
 */
export function groupCounts(group) {
  const parts = [];
  if (group.toolCount) parts.push(`${full(group.toolCount)} ${plural(group.toolCount, 'tool', 'tools')}`);
  if (group.endpointCount) parts.push(`${full(group.endpointCount)} ${plural(group.endpointCount, 'call', 'calls')}`);
  return parts.map((p) => ` · ${p}`).join('');
}

/**
 * The sentence under "What each scope reaches". It promises a tool beside its
 * HTTP call only when the manifest pairs them: production's tools carry no
 * `mirrors`, so there every group lists its tools, then its calls.
 */
export function reachSubtitle(manifest) {
  const paired = (manifest?.tools ?? []).some((t) => t.mirrors);
  return paired
    ? 'A tool and the plain HTTP call that answer the same question sit together.'
    : 'Grouped by the scope each one needs: the MCP tools, then the plain HTTP calls.';
}

/** A group, with the counts its heading states. */
function counted(key, entries) {
  return {
    key,
    // Derived, not a lookup table: the group name IS the scope family the
    // server publishes. A title typed in here is a second list to drift.
    title: key === 'open' ? 'Open to any token' : key.charAt(0).toUpperCase() + key.slice(1),
    entries,
    toolCount: entries.filter((e) => e.tool).length,
    endpointCount: entries.reduce((n, e) => n + e.endpoints.length, 0),
  };
}

/** Everything one entry can be found by, lowercased once. */
function haystack(entry, groupKey) {
  return [
    groupKey,
    entry.tool?.name,
    entry.tool?.title,
    entry.tool?.description,
    ...(entry.scopes ?? []),
    ...entry.endpoints.flatMap((r) => [r.path, r.method, r.what]),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Search, without a search service.
 *
 * All three references we looked at rely on an indexed search product. This is
 * the substitute that costs nothing: a plain substring match over the manifest
 * the page already holds. A group with nothing left is dropped rather than
 * shown as an empty heading, and the counts are recomputed so a heading never
 * overstates what is under it.
 */
export function filterGroups(groups, query) {
  const q = (query ?? '').trim().toLowerCase();
  if (!q) return groups;
  return (groups ?? [])
    .map((group) => ({
      group,
      kept: group.entries.filter((e) => haystack(e, group.key).includes(q)),
    }))
    .filter(({ kept }) => kept.length > 0)
    .map(({ group, kept }) => counted(group.key, kept));
}

/**
 * The connection facts, read off the manifest and nowhere else.
 *
 * A key the manifest did not publish produces no line at all. An invented
 * "Transport: streamable-http" on a deployment that changed its mind is the
 * defect this whole file is arranged to prevent.
 *
 * The workspace-scoped URL is published as its own line because Linear does
 * the same with its read-only URL and Sentry with its scope-in-the-path form:
 * three lines that answer a security question before it is asked. We had that
 * variant in the manifest and were showing it nowhere.
 */
export function mcpFacts(manifest) {
  const mcp = manifest?.mcp;
  if (!mcp) return [];
  const facts = [];
  const add = (label, value, note) => {
    if (value !== undefined && value !== null && value !== '') facts.push({ label, value, note });
  };
  add('Endpoint', mcp.endpoint, 'Every call is a POST here, authenticated.');
  add(
    'Locked to one workspace',
    mcp.workspace_endpoint,
    'A client that names its workspace in the URL is refused a credential for any other one.',
  );
  add('Transport', mcp.transport);
  add('Session', mcp.session);
  add('Authentication', mcp.auth);
  // THE OTHER REVISIONS, WITHOUT THE PINNED ONE AMONG THEM. The server
  // publishes its own revision as the first element of `accepts_revisions`, so
  // this line used to read "2025-06-18 — also accepts 2025-06-18, 2025-03-26".
  // A reader who sees the same date on both sides of "also" stops to check
  // whether they misread it, which is the opposite of what the line is for.
  const alsoAccepts = (mcp.accepts_revisions ?? []).filter((r) => r !== mcp.spec_revision);
  // ONLY BESIDE AN ERA. Production publishes `spec_revision: 2026-07-28` with
  // no era (checked 2026-10-05): printed alone, that is exactly the flattering
  // claim the paragraph below describes, so it waits for its correction.
  add(
    'Spec revision',
    mcp.era &&
      mcp.spec_revision &&
      (alsoAccepts.length
        ? `${mcp.spec_revision} — also accepts ${alsoAccepts.join(', ')}`
        : mcp.spec_revision),
  );
  // THE ERA, AND IT SITS RIGHT UNDER THE REVISION ON PURPOSE. This page
  // published `2026-07-28` for months, which is a MODERN revision this server
  // does not implement — it answers `initialize` and validates none of the
  // per-request metadata that revision requires. The revision alone was the
  // thing that misled; the era is the fact underneath it, and it is what an
  // integrator needs before they try rather than after: a modern-only client
  // cannot talk to a legacy server at all.
  add(
    'Protocol era',
    mcp.era && `${mcp.era} — the handshake generation of MCP, not the per-request one`,
    mcp.era_note,
  );
  // NAMED BECAUSE ITS ABSENCE IS THE EXPENSIVE KIND. A developer who assumes
  // the MCP pagination contract writes a loop that silently misses rows.
  add('Pagination', mcp.pagination === null ? 'none — no cursor, no nextCursor' : mcp.pagination, mcp.pagination_note);
  add(
    'Longest answer',
    typeof mcp.response_token_ceiling === 'number'
      ? `about ${mcp.response_token_ceiling.toLocaleString('en-US')} tokens`
      : null,
    'Over that it is refused rather than cut short — a truncated answer reads like a complete one.',
  );
  return facts;
}

/**
 * Where a script sends its calls: the `origin` the manifest names, else the
 * host of the MCP endpoint (the local mcp-server publishes no origin).
 */
export function apiOrigin(manifest) {
  if (manifest?.origin) return manifest.origin;
  try {
    return new URL(manifest.mcp.endpoint).origin;
  } catch {
    return '';
  }
}

/**
 * The one example that proves a credential works.
 *
 * THE OPPOSITE CHOICE FROM `exampleFor`, deliberately. That one shows the owner
 * their own data and so skips the scope-free route, which would match every
 * tick-set. This one answers "is my token accepted", so it must be the call
 * that cannot 403 — and that is exactly the route demanding no scope.
 *
 * PRINTED ONCE, AND IT RUNS (Developer redesign, app audit 2026-09-30). It was
 * printed twice, the second time with a made-up token, and on production
 * neither copy could run: it went to the mcp. host instead of the API origin,
 * and the scope-free route there is `/api/tools/[name]` with a literal
 * `[name]`. Now the origin is the manifest's own and `[name]` is filled with
 * the first tool that needs no scope (cvl_whoami). A route whose placeholder
 * cannot be filled is skipped rather than printed broken.
 */
export function authExample(manifest) {
  const free = (manifest?.tools ?? []).find((t) => (t.scopes ?? []).length === 0);
  const runnable = (manifest?.endpoints?.read ?? [])
    .filter((r) => (r.scopes ?? []).length === 0)
    .map((r) => (r.path.includes('[name]') && free ? { ...r, path: r.path.replace('[name]', free.name) } : r))
    .find((r) => !/\[[^\]]*\]/.test(r.path));
  if (!runnable) return null;
  return { route: runnable, curl: curlFor(apiOrigin(manifest), runnable, 'YOUR_TOKEN') };
}

/**
 * The counts beside the two doors, in the page's one word for writing. A tool
 * "changes something" when it needs a write scope, which on production is
 * exactly `writes.tools` (8 of 43).
 */
export function doorCaptions(manifest) {
  if (!manifest) return null;
  const writes = new Set(manifest.scopes?.writes ?? []);
  const tools = manifest.tools ?? [];
  const writing = tools.filter((t) => (t.scopes ?? []).some((s) => writes.has(s))).length;
  const reads = (manifest.endpoints?.read ?? []).length;
  const changes = (manifest.endpoints?.write ?? []).length;
  const mcp = `${full(tools.length)} ${plural(tools.length, 'tool', 'tools')}`;
  const http = `${full(reads)} ${plural(reads, 'call', 'calls')} that read`;
  return {
    origin: apiOrigin(manifest),
    mcp: writing ? `${mcp}, ${full(writing)} of which ${plural(writing, 'changes', 'change')} something.` : `${mcp}.`,
    http: changes ? `${http} and ${full(changes)} that ${plural(changes, 'changes', 'change')} something.` : `${http}.`,
  };
}

/**
 * The call budget — AS A GAUGE, NOT A CEILING.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * per credential." and stopped. Two things were wrong with that, and only one
 * of them is about wording.
 *
 * FIRST, it was a limit with no reading. An owner could learn the ceiling from
 * this page and still have no idea how close they were to it, which is the one
 * question the number is for. The server now reports consumption on every
 * authenticated answer, so the page names those headers, says which of the
 * several buckets the singular header describes — unstated, it would mean a
 * different thing call to call — and says where to read the whole picture.
 *
 * SECOND, "per credential" was a figure untrue for a credential class the
 * server already implements: `bucketsFor` gives a credential that can span
 * workspaces a tighter 60/5,000 pair, while the manifest publishes only the
 * [removed when published: a note that named a real site or a private business detail]
 * about, and this reads it rather than restating it.
 *
 * EVERY CLAUSE IS CONDITIONAL ON THE MANIFEST HAVING PUBLISHED IT. A deployment
 * that sends no rate-limit headers gets the ceiling sentence and nothing else,
 * rather than a page naming headers that deployment does not send.
 */
export function limitsSentence(manifest) {
  const limits = manifest?.limits;
  if (!limits || typeof limits.calls_per_minute !== 'number') return quotaSentence(manifest?.quota);
  const minute = limits.calls_per_minute.toLocaleString('en-US');
  const day = limits.calls_per_day?.toLocaleString('en-US');
  const per = limits.applies_to ? `per ${limits.applies_to}` : 'per credential';
  const parts = [
    day
      ? `${minute} calls a minute and ${day} a day, ${per}.`
      : `${minute} calls a minute, ${per}.`,
  ];
  if (limits.note) parts.push(limits.note);

  const headers = limits.headers;
  if (headers?.limit && headers.remaining && headers.reset) {
    const describes = limits.header_describes
      ? `, describing ${limits.header_describes}`
      : '';
    // "EVERY AUTHENTICATED ANSWER" WAS NOT TRUE, and the exception is the one a
    // client is most likely to meet. The REST door demands the route's scopes
    // BEFORE it charges (.archive/web/lib/principal.ts, resolvePrincipal), so a 403 for a missing
    // scope spends nothing and stamps no headers — as does any refusal at the
    // door. Said in the same breath as the promise, because a reader who parses
    // the triple on every response writes a client that breaks on a refusal.
    parts.push(
      `That is the cap. For the reading: every answer we charge for carries ${headers.limit}, ${headers.remaining} and ${headers.reset}${describes}. A call we refuse at the door carries none of them — no token, a token we do not accept, or a token missing that route's scopes — because nothing was spent and there is no figure to report.`,
    );
    if (limits.reset_unit) parts.push(`Reset is ${limits.reset_unit}.`);
    if (headers.policy && headers.current) {
      parts.push(
        `${headers.current} and ${headers.policy} are also sent, in the shape of an IETF DRAFT rather than a published RFC — pin to the ${headers.limit.replace(/-Limit$/, '-*')} triple, which is not going to move.`,
      );
    }
  }
  if (limits.read_consumption_at) {
    parts.push(
      `To read current consumption without waiting for a refusal, call cvl_whoami or GET ${limits.read_consumption_at}. That call is charged, the same as any call we answer — we are not going to pretend otherwise. A call refused at the door is not.`,
    );
  }
  return parts.join(' ');
}

/**
 * THE LIMITS PRODUCTION PUBLISHES, which this page never read. Production sends
 * `quota` (per token, and per token within one workspace) and no `limits`,
 * so the "How often it answers" section was silently missing there. Each
 * clause stands only on a field that was published: the second sentence is
 * said only where `quota.note` says it.
 */
function quotaSentence(quota) {
  const pc = quota?.per_credential;
  if (!pc || typeof pc.minute !== 'number') return null;
  const pair = (b) => (typeof b.day === 'number' ? `${full(b.minute)} a minute and ${full(b.day)} a day` : `${full(b.minute)} a minute`);
  const pw = quota.per_credential_per_workspace;
  let line = `${pair(pc).replace(' a minute', ' calls a minute')} for each token`;
  if (pw && typeof pw.minute === 'number') line += `, and ${pair(pw)} for each token within one workspace`;
  line += '.';
  const note = String(quota.note ?? '');
  const past = [];
  if (/429/.test(note)) past.push('Past that the call is refused with a 429 that names the limit');
  if (/most of a day/.test(note)) past.push('the daily limit can take most of a day to reset');
  const said = past.join('; ');
  if (said) line += ` ${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
  return line;
}
