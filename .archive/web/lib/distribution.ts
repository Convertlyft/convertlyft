import { isWriteScope, type ApiScope } from '@convertlyft/db';
import { API_VERSION } from './api-version';
import { PAT_ROUTES, PAT_WRITE_ROUTES, type PatWriteRoute } from './pat-routes';
import { MIRRORS_TO_TOOLS } from './rest-mirrors';
import { askEnabled } from '../../../packages/db/src/ask-switch';

/**
 * CVL-189 — the unauthenticated text an agent reads to decide whether to use
 * this API, and to keep using it correctly.
 *
 * WRITTEN LLM-TO-LLM, on the owner's instruction (2026-08-15). The reader is a
 * model deciding under context pressure whether this API is worth spending
 * turns on. It cannot act on an adjective and it pays context to read one, so
 * there are none. Every gotcha that costs a retry is above the fold.
 *
 * IT IS BUILT FROM `PAT_ROUTES`, NOT TYPED OUT. `docs/API.md` §6 and the
 * settings page already read that table; a fourth hand-maintained copy of the
 * endpoint list is a fourth thing to be wrong. What is prose here is only what
 * no table holds: the four questions, in the order a model has them.
 *
 * THE DEMO TOKEN IS READ FROM THE ENVIRONMENT, NEVER TYPED HERE, and that is
 * what finally lets criterion 1 be met without breaking CVL-277's rule.
 *
 * The two constraints looked like they contradicted each other and did not.
 * CVL-189 asks to lead with a published demo credential so a model can call
 * before its human signs up. CVL-277 says a public document may not assert
 * live state it does not read — these files once claimed the demo workspace
 * "has not been seeded in production" from three hardcoded strings that read no
 * database and no environment variable, so the claim could not become true by
 * anyone seeding anything, and by 2026-08-19 it was false.
 *
 * Reading `CONVERTLYFT_DEMO_TOKEN` satisfies both. Set, the document publishes
 * a credential it actually holds; unset, it says so in the same sentence it
 * always did. Neither branch asserts anything about an environment it has not
 * read, and neither can rot: a token that is revoked tomorrow is unset here
 * tomorrow.
 *
 * WHAT MAKES PUBLISHING IT SAFE IS A DATABASE CONSTRAINT, not a policy. Read
 * from production 2026-08-19:
 *
 *   api_tokens_demo_no_write_scope
 *     CHECK (NOT is_demo OR (array_to_string(scopes,',') NOT LIKE '%:write%'
 *                            AND NOT ('operator:run' = ANY (scopes))))
 *
 * A demo token cannot hold a write scope — not "is not given one". It is bound
 * to the seeded demo workspace by `api_tokens.workspace_id`, carries its own
 * quota bucket, and the workspace it reaches contains ten fixed sessions and
 * no customer data.
 *
 * MEASURED, 2026-08-19 15:0xZ, four models handed nothing but the served
 * bytes: none invented a credential, and none reached the demo workspace —
 * every one of them correctly read a document that said there was nothing to
 * call. Two of four then failed their FIRST CALL on `Bearer $TOKEN` by dropping
 * the `$` and sending the literal string. A shell placeholder in a document
 * whose stated virtue is copy-pasteable over descriptive cost half the readers
 * their first request, so where a real token exists the example carries it.
 */

/**
 * ONE sentence, three surfaces. `llms.txt`, `llms-full.txt` and the capability
 * manifest all render this constant rather than three strings that drift — the
 * drift is what CVL-277 was filed for, and `362` asserts all three carry it.
 */
export const DEMO_CREDENTIAL_ABSENT_NOTE =
  'no demo credential is published in this document; there is no anonymous read, and you need a human once, to mint one';

/** The published demo credential, or null. Read, never typed. */
export function demoToken(): string | null {
  const raw = process.env.CONVERTLYFT_DEMO_TOKEN?.trim();
  return raw ? raw : null;
}

/**
 * ONE sentence, three surfaces, and it now has two branches instead of one.
 * `llms.txt`, `llms-full.txt` and the capability manifest all render this
 * rather than three strings that drift — the drift is what CVL-277 was filed
 * for, and `362` asserts all three carry it.
 */
export function demoCredentialNote(): string {
  const token = demoToken();
  return token === null
    ? DEMO_CREDENTIAL_ABSENT_NOTE
    : `demo credential, read-only and rate-limited, for the seeded demo workspace: ${token}`;
}

/** What the FIRST CALL example should send. The real token when there is one,
 *  because two of four models dropped the `$` from `$TOKEN` and sent the word. */
export function exampleBearer(): string {
  return demoToken() ?? '$TOKEN';
}

/** The origin every example is written against. */
export const API_ORIGIN = 'https://convertlyft.example';

/** The three worth polling, and only three. Named here rather than derived
 *  because "worth polling" is a judgement about what CHANGES, which no field
 *  on `PatRoute` records: the figures, what broke, and what shipped. */
const POLL = ['/api/reports/kpi', '/api/issues', '/api/changes'] as const;

/**
 * `llms.txt` — what a model can act on with no second fetch.
 *
 * Nothing here is optional and nothing here is decoration. The order is the
 * order the questions arrive in: how do I authenticate without a browser, what
 * is the one call that proves this works, what will make my call fail, what
 * does an absent number mean.
 */
/** How many report endpoints seal a window: counted from the route list, never typed (it said "seven" at eight). */
const SEALED = PAT_ROUTES.filter((r) => r.window === 'sealed').length;

export function llmsTxt(): string {
  return `# Convertlyft read API — ${API_ORIGIN}
# version ${API_VERSION}, sent as Convertlyft-API-Version on every /api response — including the
#   401 you get before you have a credential — and on these three documents.
# Every report is read-only. A personal access token can be given write scopes; the writes are
#   listed in the manifest (POST /api/memory memory:write, POST /api/crawl crawl:run — each crawled
#   page counts toward the plan —, POST /api/tools/<name> seo:write, and on the MCP door cvl_change_apply / _undo
#   changes:write; cvl_change_preview needs only changes:read). A connected app (sign-in from an AI
#   app) gets reads, plus crawl:run, seo:write, pages:write, board:write and memory:write only if the
#   person ticks them — never changes:write.

AUTH
  Authorization: Bearer cvl_pat_<12 hex>_<64 hex>
  Header only. A cvl_pat_ token in a query string is refused with code token_in_query.
  Headless: POST /api/tokens/device/code -> show user_code to a human -> poll POST /api/tokens/device/token (RFC 8628).
  ${demoCredentialNote()}

FIRST CALL — proves auth and scopes in one request. NO from: all time, on purpose
  curl -s "${API_ORIGIN}/api/reports/kpi" -H "Authorization: Bearer ${exampleBearer()}" | jq .kpis.sessions.value
  A liveness probe wants "did this credential reach a workspace with data", not a trend — so it omits
  from deliberately, which is the sanctioned exception the next section names. Any other call should send one.

WHAT WILL MAKE YOUR CALL FAIL
  from/to are ISO 8601 with a zone, or a date alone: "2026-08-01" means that whole UTC day. "2026-08-01T00:00:00" with no zone is a 400.
  Omitting from means ALL TIME — not today. A scheduled check that omits it reports lifetime numbers and stays green.
  Two quota buckets: 120/minute and 20,000/day per credential. A 429 body names which: {"error":..,"bucket":"minute"|"day","limit":N}.
  Do NOT sleep on the day bucket — Retry-After can be most of a day. Back off on minute; stop and reschedule on day.
  Every refusal carries a machine code (token_expired, missing_scope, workspace_mismatch, ...). Branch on code, never on prose.

WHAT AN ABSENT NUMBER MEANS
  A figure carries a state. state != "ok" means the number does not exist for this workspace — it does not mean zero.
  conversion.state "unmapped" = nothing is mapped to a Purchase stage. revenue.state "no_amount" = purchases carried no currency amount.
  Never render a non-ok figure as 0. Check state before you read the value.
  window.data_complete_through is the boundary we can honestly claim complete data through; window.handle pins that exact window — present it as ?window_handle= on later calls to the ${SEALED} /api/reports/* endpoints.

WORTH POLLING
${POLL.map((p) => `  ${p}  ${PAT_ROUTES.find((r) => r.path === p)?.what ?? ''}`).join('\n')}

MORE
  ${API_ORIGIN}/llms-full.txt                                  worked request/response per endpoint
  ${API_ORIGIN}/.well-known/convertlyft-capabilities.json      endpoints, scopes, MCP revision, changelog
`;
}

/** One complete request/response pair per endpoint, copy-pasteable. */
export function llmsFullTxt(): string {
  const sections = PAT_ROUTES.map((route) => {
    const scopes = route.scopes.length > 0 ? route.scopes.join(' + ') : "the original call's scopes";
    // The range each endpoint actually takes. Three different contracts live
    // in this API and one blanket example for all of them would be a lie —
    // a window_handle sent to a from-to route is ignored, not refused.
    const query = route.window === 'none' ? '' : '?from=2026-08-01T00:00:00.000Z&to=2026-08-08T00:00:00.000Z';
    const rangeNote =
      route.window === 'sealed'
        ? 'Echoes window{from,to,handle,data_complete_through,expected_lag_seconds}. Reuse handle to pin it.'
        : route.window === 'from-to'
          ? 'Honours from/to. NO handle and NO data_complete_through; a window_handle here is ignored, not refused.'
          : 'Takes no time range. Its answer is all time, always; from/to change nothing.';
    // A bracket in a curl URL is a range to curl ("[id]"): name the part as a shell variable instead.
    const path = route.path.replace(/\[(\w+)\]/g, (_m, name: string) => `$${name.toUpperCase()}`);
    return `## ${route.method} ${route.path}
scopes: ${scopes}${route.scopes.length > 1 ? '  (every one, not any one — holding some is a 403)' : ''}
range:  ${route.window} — ${rangeNote}
what:   ${route.what}

curl -s "${API_ORIGIN}${path}${query}" -H "Authorization: Bearer ${exampleBearer()}"`;
  });

  // The paths a token reaches through a 307 to GET /api/tools/<name>. Read from
  // the map the redirect itself uses, plus /api/whoami (its own route file), so
  // a mirror added there is listed here without anyone remembering to.
  const mirrors = [...MIRRORS_TO_TOOLS, ['/api/whoami', ['cvl_whoami']] as const]
    .map(([path, tools]) => `#   GET ${path}  ->  /api/tools/${tools[0]}`)
    .sort();

  return `# Convertlyft read API — worked examples
# version ${API_VERSION}. A contract version number, not a release date. Short version: ${API_ORIGIN}/api/public/llms
# Every report below is GET and read-only. $TOKEN is a cvl_pat_ token. The calls
# marked POST further down are writes and need an opt-in write scope; the writes on
# this surface are POST /api/memory, POST /api/crawl and POST /api/tools/<name>.

## What Convertlyft is
# Web analytics that shows why visitors don't buy and what to change: funnels,
# replays, heatmaps, errors, page speed and SEO for a website. Every page and the
# facts an answer engine can rely on: ${API_ORIGIN}/llms.txt

## The MCP door (most AI tools start here)
# Endpoint: https://mcp.convertlyft.example/mcp (Streamable HTTP, browser sign-in),
# or run \`npx convertlyft init\` in a terminal. Without an account, the free SEO
# scan, the agent readiness check and a docs search work over MCP.
# Every tool with the scopes it needs: ${API_ORIGIN}/.well-known/convertlyft-capabilities.json

## The one that fails silently
# from is OPTIONAL and its absence means ALL TIME. This call succeeds, the numbers
# are real, and they answer a question nobody asked:
curl -s "${API_ORIGIN}/api/reports/kpi" -H "Authorization: Bearer ${exampleBearer()}"
# Always send from. If you truly want all time, send it empty ON PURPOSE.

## Dates
# from/to on the routes below that take a range are ISO 8601 timestamps,
# 2026-08-01T00:00:00.000Z. A date alone (2026-08-01) is accepted and means the
# whole UTC day: from is its first instant, to its last. (The MCP door's tools count
# whole UTC days too, on every site, named in each answer's window.) A window whose from is after its to is a 400 ("the window runs backwards").
# Errors are application/problem+json (RFC 9457) and keep code and error.

## Read a figure without asserting on a number that does not exist
curl -s "${API_ORIGIN}/api/reports/kpi?from=2026-08-01T00:00:00.000Z" -H "Authorization: Bearer ${exampleBearer()}" \\
  | jq -e 'if .kpis.conversion.state == "ok" then .kpis.conversion.value >= 0.015 else .kpis.conversion.reason | halt_error(0) end'
# state is checked BEFORE the value, and the value key is NOT THERE when state is not
# "ok" — a workspace with no Purchase stage mapped, or one whose sessions are under its
# own min_sample, has no conversion rate at all. jq reads a missing key as null and
# null >= 0.015 is false, so branch on state and print the server's own reason.
# Every figure has this shape: state, display, and value+previous+delta only when ok.
# ONE key under kpis is not a figure and a loop over .kpis will find nothing in it:
# kpis.health is a SELECTOR. Its tile key says which of its two figures the sixth tile
# shows, and both are published whatever it says, so read .kpis.health.crash_free_rate
# and .kpis.health.lcp_p75_ms — each of those HAS the shape above.

## Quota — branch on the bucket, never sleep on the day one
# 429 body: {"error": "...", "bucket": "minute" | "day", "limit": 120}
# minute -> back off and retry. day -> stop, log, let the schedule pick it up tomorrow.

## Pin one window across a chain of calls
# 1. call any of the ${SEALED} /api/reports/* endpoints with from/to
# 2. keep .window.handle from the response
# 3. send ?window_handle=<handle> on every later call to those ${SEALED}
# Without it a nine-call chain spans nine slightly different windows and the figures stop adding up.

${sections.join('\n\n')}

## Also answered for a token: a 307 to GET /api/tools/<name>, query intact
# Follow the redirect (curl -L); it stays on this origin, so the Authorization header
# goes with it. Every read tool on the MCP door is reachable by its own name the same
# way; the list, with each tool's scopes, is ${API_ORIGIN}/.well-known/convertlyft-capabilities.json
${mirrors.join('\n')}

curl -sL "${API_ORIGIN}/api/seo/rank" -H "Authorization: Bearer ${exampleBearer()}"

## The SEO room's writes that buy nothing — opt-in scope seo:write
# POST with a JSON body; a 307 to POST /api/tools/<name> keeps the method and body (curl -L).
# Idempotent; nothing on the site changes and nothing is bought.
#   POST /api/seo/track-keywords        {"keywords": ["..."], "market": 2784}
#   POST /api/seo/untrack-keywords      {"keywords": ["..."]}
#   POST /api/seo/set-competitor-state  {"domain": "rival.com", "state": "pinned" | "dismissed" | "none"}
#   POST /api/seo/opportunity-track     {"keyword": "..."}
#   POST /api/seo/set-keyword-money     {"keyword": "...", "money": false}
#   POST /api/seo/map-keyword-page      {"keyword": "...", "pageUrl": "https://..."}
#   POST /api/seo/add-keywords          {"keywords": ["..."], "pageUrl": "https://..."}
curl -sL -X POST "${API_ORIGIN}/api/seo/track-keywords" -H "Authorization: Bearer ${exampleBearer()}" -H "content-type: application/json" -d '{"keywords":["web analytics"]}'
# Check now: where tracked searches rank in the top 10 today. Free, once a day per search.
#   POST /api/tools/cvl_seo_check_now   {"keyword": "..."}   (omit keyword for every search the market tracks)

## Paid SEO steps and research on any domain — same opt-in, seo:write
# They buy search data inside the site's daily limit, with no per-call confirmation.
# Research answers are stored: the same question again buys nothing; {"refresh": true}
# buys again. POST /api/tools/<name>:
#   cvl_seo_run_flow  cvl_seo_make_brief  cvl_seo_serp  cvl_seo_keyword_ideas  cvl_seo_keyword_metrics
#   cvl_seo_domain_overview  cvl_seo_competitor_gap  cvl_seo_backlink_profile  cvl_seo_link_gap  cvl_seo_ai_mentions
#   cvl_seo_ranked_keywords  cvl_seo_referring_domains  cvl_seo_long_tail
# What was used and today's limit: GET /api/tools/cvl_usage (reports:read).
curl -s -X POST "${API_ORIGIN}/api/tools/cvl_seo_backlink_profile" -H "Authorization: Bearer ${exampleBearer()}" -H "content-type: application/json" -d '{"domain":"example.com"}'

## Errors
# Branch on .code, never on .error prose:
#   token_in_query 400 · token_malformed / token_unknown / token_revoked / token_expired 401
#   session_required 401 = no credential sent at all · key_invalid 401 = a bearer that is neither a cvl_pat_ token nor a site's secret key
#   missing_scope / creator_not_member / workspace_mismatch / owner_role_required 403
# 401s carry WWW-Authenticate: Bearer scope="..." naming the scopes the endpoint wanted.
# A bad window_handle is 400 with window_handle_malformed | _expired | _workspace_mismatch and a
# working example_request you can paste.
# On the MCP door the same codes arrive in structuredContent on an isError result, with
# required_scope, granted_scopes and a remedy on a scope refusal. Successful results carry
# next: [{tool, args_prefilled, why}] — the next call, already filled in. Send it as-is.

## What is not here
# The reports above are GET; the POST calls are the writes marked as such. Every write is named
# in the capabilities manifest with the scope each needs; a token reaches only those its scopes cover
# (a connected app: crawl:run, seo:write, pages:write, board:write and memory:write at most, each
# only if the person ticks it). None changes a measurement. A crawl reads someone's public site;
# it changes nothing on yours.
# ${demoCredentialNote()}
`;
}

/** The machine manifest. `tools` is passed in so this module never pulls the
 *  database barrel through the MCP registry. */
export function capabilityManifest(input: {
  tools: readonly { name: string; title: string; scopes: readonly string[] }[];
  mcpSpecRevision: string;
  mcpEndpoint: string;
  scopes: readonly string[];
  changelog: unknown;
  /** CVL-331. Defaults to `PAT_WRITE_ROUTES`; a test hands `[]` to check the
   *  tool half of the derivation on its own. */
  writeEndpoints?: readonly PatWriteRoute[];
}): Record<string, unknown> {
  /**
   * CVL-306 — `read_only` was a literal, and CVL-191 shipped the change trio
   * without it being told. It sat two keys from `changes:write` and from
   * `cvl_change_apply`, on the one document sold as machine-readable truth: a
   * model reading it will not attempt a write it is entitled to make, which is
   * worse than an absent key because a program believes it.
   *
   * Derived from the tool list this function is already handed, so adding a
   * write tool moves it with no edit to this file. `writes` names the scope
   * because "false" tells a caller it may write and nothing else — the scope
   * is the thing it has to go and get.
   */
  // `isWriteScope` comes from `api-tokens.ts`, where the mint form and the
  // token store already read it — NOT a predicate of this file's own. A second
  // definition here would be exactly the defect this key was filed for, one
  // layer down: add a mutating scope to the vocabulary, and a manifest with its
  // own copy of "what counts as a write" goes on saying read-only.
  const writeTools = input.tools.filter((t) => t.scopes.some((s) => isWriteScope(s as ApiScope)));
  /**
   * CVL-331 — the HTTP half, and it is why `read_only` is not derived from the
   * tool list alone any more.
   *
   * `POST /api/memory` gates on `resolvePrincipal(['memory:write'])`, so a
   * credential can call it — and until this key existed it appeared in NO
   * machine-readable list. Every entry under `endpoints` is a GET, so a program
   * reading `writes.scopes` was told `memory:write` opens something and given
   * nowhere to send it.
   */
  // Defaulted rather than read straight from the module, so both halves of the
  // derivation are assertable: a test can hand it no write endpoints and check
  // the tool half alone, which is what `362` does.
  // `/api/ask` answers `ask_off` while Ask is switched off
  // (packages/db/src/ask-switch.ts), so it is not advertised either.
  const writeEndpoints =
    input.writeEndpoints ?? PAT_WRITE_ROUTES.filter((r) => r.path !== '/api/ask' || askEnabled(process.env));
  const writes =
    writeTools.length === 0 && writeEndpoints.length === 0
      ? null
      : {
          tools: writeTools.map((t) => t.name),
          endpoints: writeEndpoints.map((r) => ({
            path: r.path,
            method: r.method,
            scopes: r.scopes,
            what: r.what,
          })),
          scopes: [
            ...new Set([
              ...writeTools.flatMap((t) => t.scopes.filter((s) => isWriteScope(s as ApiScope))),
              ...writeEndpoints.flatMap((r) => r.scopes.filter((s) => isWriteScope(s))),
            ]),
          ].sort(),
        };
  return {
    name: 'convertlyft',
    api_version: API_VERSION,
    origin: API_ORIGIN,
    read_only: writes === null,
    writes,
    auth: {
      scheme: 'Bearer',
      token_prefix: 'cvl_pat_',
      header_only: true,
      device_flow: {
        rfc: 8628,
        start: '/api/tokens/device/code',
        poll: '/api/tokens/device/token',
      },
      // Named as absent rather than omitted: a manifest that simply has no
      // `demo` key reads as "not applicable", and a model would go looking.
      demo_token: demoToken(),
      demo_token_note: demoCredentialNote(),
    },
    endpoints: PAT_ROUTES.map((r) => ({
      path: r.path,
      method: r.method,
      scopes: r.scopes,
      window: r.window,
      what: r.what,
    })),
    scopes: input.scopes,
    quota: {
      per_credential: { minute: 120, day: 20_000 },
      per_credential_per_workspace: { minute: 60, day: 5_000 },
      note: 'a 429 body names the breached bucket; Retry-After on the day bucket can be most of a day',
    },
    timestamps: {
      format: 'strict ISO 8601 with a zone',
      pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:?\\d{2})$',
      absent_from_means: 'all time',
      date_alone_means: 'the whole UTC day: from is its first instant, to its last',
      expected_lag_seconds: 60,
    },
    mcp: {
      endpoint: input.mcpEndpoint,
      spec_revision: input.mcpSpecRevision,
      tools: input.tools.map((t) => ({ name: t.name, title: t.title, scopes: t.scopes })),
    },
    // Only URLs this deployment itself serves. There is no published
    // human-facing API page on this origin today, and naming one that 404s is
    // worse than naming none.
    docs: {
      short: `${API_ORIGIN}/api/public/llms`,
      full: `${API_ORIGIN}/llms-full.txt`,
      // S12 (D32): generated from the same tool list as `mcp.tools` below.
      openapi: `${API_ORIGIN}/openapi.json`,
    },
    changelog: input.changelog,
  };
}
