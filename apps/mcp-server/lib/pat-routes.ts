/**
 * THE PAT-REACHABLE ROUTE ALLOWLIST.
 *
 * Every route a personal access token can reach on this server, and the scopes
 * it demands. Ported from `.archive/web/lib/pat-routes.ts` and re-pointed at
 * the routes THIS server actually serves — the archive's table named Next.js
 * App Router paths that no longer exist, and publishing those would have been
 * a document describing a deployment nobody can call.
 *
 * Three live consumers need the same list, which is why it is a table and not
 * prose in a markdown file:
 *
 *   - `rest.ts`, which dispatches on it. A path absent here is a 404 by
 *     construction: there is no second table of handlers to fall through to.
 *   - the settings surface, which builds the copyable example from the scopes
 *     the owner actually ticked. A line that would 401 or 403 is a defect, so
 *     the example route is CHOSEN from this table rather than hardcoded.
 *   - `allowlist.test.ts`, which asserts the two directions the archive's
 *     file-walking test asserted by proxy: every published route has a
 *     handler, and every handler is published. The archive walked its route
 *     files because its handlers WERE files; ours are entries in one map, so
 *     the same property is checked directly against the map rather than
 *     inferred from the filesystem.
 *
 * TYPE-ONLY IMPORT of `ApiScope`, deliberately, and the archive's reason still
 * holds: a browser surface reads this shape, and a VALUE import from the db
 * barrel drags `pg` into the bundle while typecheck stays green.
 */
import type { ApiScope } from '../../../packages/db/src/api-tokens';

/**
 * The scopes a READ route in this server may ask for. Every reader route is
 * typed to this, so "no read route can demand a write scope" is a compile
 * error rather than a test someone remembers to write.
 */
export const READ_SCOPES = [
  'workspaces:read',
  'reports:read',
  'sessions:read',
  'replays:read',
  'issues:read',
  'board:read',
  'changes:read',
  'proposals:read',
  // `memory:read` is here and `memory:write` deliberately is not: this list is
  // the ceiling a read credential is given, and a write must be a minted,
  // owner-scoped PAT rather than something every read token carries by default.
  'memory:read',
] as const satisfies readonly ApiScope[];

export type ReadScope = (typeof READ_SCOPES)[number];

export interface PatRoute {
  /** As published. Dynamic segments keep their bracket form. */
  path: string;
  method: 'GET';
  /** EVERY one must be held — the resolver enforces the conjunction. */
  scopes: readonly ReadScope[];
  /**
   * WHAT THIS ENDPOINT DOES WITH A TIME RANGE. Publishing one blanket promise
   * for all of them was a defect the archive names: a caller told that a
   * window is pinned, who then sends that to a route which recomputes `to`,
   * gets silent drift — the exact thing a pinned window exists to prevent.
   *
   *   from-to  reads plain `from`/`to` as ISO dates. No completeness boundary.
   *   none     takes no time range at all. Its answer is all time, always.
   *
   * `sealed` — the archive's third answer, where a `window_handle` pins a
   * window and the reply echoes `data_complete_through` — is NOT offered by
   * this server and is absent from the union on purpose. The sealing machinery
   * did not come across in this port, and publishing a value whose promise
   * nothing here keeps is worse than publishing neither. It is a row in the
   * gap table, not a string in this file.
   */
  window: 'from-to' | 'none';
  /** Plain language, for an owner reading the settings page. */
  what: string;
}

/**
 * THE WRITE HALF, kept as its own list rather than folded into the one above.
 *
 * `PatRoute` pins `method: 'GET'` on purpose: the table above is the READER
 * allowlist and the settings page builds a read example from it. Widening it
 * would blur "what a read token reaches" with "what a write token can do".
 *
 * THIS LIST HAS EXACTLY ONE ENTRY AND THAT IS DELIBERATE. The archive's write
 * allowlist was one route; this port keeps it at one. Three write scopes exist
 * in the vocabulary (`changes:write`, `proposals:write`, `operator:run`) and
 * this server offers no route and no tool for any of them — they belong to
 * composers that did not come across. A door that accepted them would be a
 * door advertising a capability it cannot perform.
 */
export interface PatWriteRoute {
  path: string;
  method: 'POST';
  /** EVERY one must be held, same conjunction the resolver enforces. */
  scopes: readonly ApiScope[];
  what: string;
}

export const PAT_WRITE_ROUTES: readonly PatWriteRoute[] = [
  {
    path: '/api/ask',
    method: 'POST',
    scopes: ['operator:run'],
    what: 'One conversational turn with this workspace agent — the same engine the owner chat runs. Spends two model calls against the daily ceiling; every figure in the answer is a citation from a stored reading.',
  },
  {
    path: '/api/memory',
    method: 'POST',
    scopes: ['memory:write'],
    what: 'Append one row to this workspace decision ledger — a claim about the data, a decision, a preference or a question. It records what you concluded; it changes no measurement.',
  },
  // THE SEO ROOM'S FREE WRITES (2026-10-07), under the opt-in seo:write. Each is
  // idempotent, changes nothing on the site and buys nothing. The paid steps
  // (cvl_seo_run_flow, cvl_seo_make_brief) and the any-domain research tools run
  // under seo:write inside the daily cap since Agent Surface S11 (D17, D26); their
  // REST twin is POST /api/tools/<name>.
  { path: '/api/seo/track-keywords', method: 'POST', scopes: ['seo:write'], what: 'Track searches in a market: {"keywords": ["…"], "market": 2784}. Checks follow the market schedule; plan limits apply.' },
  { path: '/api/seo/untrack-keywords', method: 'POST', scopes: ['seo:write'], what: 'Stop tracking searches: {"keywords": ["…"], "market": 2784}.' },
  { path: '/api/seo/set-competitor-state', method: 'POST', scopes: ['seo:write'], what: 'Pin, dismiss (180 days) or clear a competitor: {"domain": "rival.com", "state": "pinned"|"dismissed"|"none"}.' },
  { path: '/api/seo/brief-keywords', method: 'POST', scopes: ['seo:write'], what: 'Add, skip or clear searches in a stored SEO content brief: {"search": "…", "keywords": ["…"], "decision": "add"|"skip"|"none"}.' },
  { path: '/api/seo/opportunity-track', method: 'POST', scopes: ['seo:write'], what: 'Act on a to-do by tracking its search: {"keyword": "…"}.' },
  { path: '/api/seo/set-keyword-money', method: 'POST', scopes: ['seo:write'], what: 'Mark a search as a money keyword or not: {"keyword": "…", "money": true|false}.' },
  { path: '/api/seo/map-keyword-page', method: 'POST', scopes: ['seo:write'], what: 'Say which page targets a search: {"keyword": "…", "pageUrl": "https://…"}. Answers the page it had before.' },
  { path: '/api/seo/add-keywords', method: 'POST', scopes: ['seo:write'], what: 'Add searches to the keyword list: {"keywords": ["…"], "pageUrl": "https://…"}.' },
  { path: '/api/seo/add-market', method: 'POST', scopes: ['seo:write'], what: 'Track the site in another market, beside the primary: {"location_code": 2840, "language_code": "en", "device": "mobile", "dry_run": true}. Checked weekly; dry_run answers first, without adding anything.' },
  { path: '/api/seo/submit-sitemap', method: 'POST', scopes: ['seo:write'], what: 'Submit a sitemap to Google Search Console: {"feedpath": "https://example.com/sitemap.xml", "confirm": true}. Without confirm it is a preview that sends nothing. Google reads it on its own schedule; re-check with GET /api/seo/sitemaps.' },
  { path: '/api/recording-paths', method: 'POST', scopes: ['seo:write'], what: 'Pages to mask or skip in recordings: {"mask_paths": ["/account/*"], "skip_paths": ["/admin/*"], "confirm": true}. * matches any run of characters. Without confirm it is a preview: which known pages each pattern matches, and nothing saved.' },
  { path: '/api/capture', method: 'POST', scopes: ['seo:write'], what: 'Record every visit, or only the ones that matter: {"capture": "every_visit" | "problems_only", "confirm": true}. Without confirm it is a preview, and nothing saved.' },
];

export const PAT_ROUTES: readonly PatRoute[] = [
  { path: '/api/whoami', method: 'GET', scopes: [], window: 'none', what: 'What this credential is: which workspace, which scopes, when it stops working, and how much of its call budget is left.' },
  { path: '/api/workspaces', method: 'GET', scopes: ['workspaces:read'], window: 'none', what: 'The workspaces this credential can read.' },
  { path: '/api/reports/kpi', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'from-to', what: 'The headline numbers — visitors, sessions, conversion and revenue over a date range.' },
  { path: '/api/sessions-summary', method: 'GET', scopes: ['sessions:read'], window: 'none', what: 'Session counts, the crash-free rate and the channel split. All time — this one takes no range at all.' },
  { path: '/api/funnels', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The funnels this site has and their steps — the ingest stage model, and any paths somebody named. The ids are the handles; names and positions are labels.' },
  { path: '/api/issues', method: 'GET', scopes: ['issues:read'], window: 'none', what: 'The grouped JavaScript errors, newest first.' },
  { path: '/api/issues/[fingerprint]', method: 'GET', scopes: ['issues:read'], window: 'none', what: 'One error group in full — when it was first and last seen, how many times, and whether it is marked resolved.' },
  { path: '/api/board', method: 'GET', scopes: ['board:read'], window: 'none', what: 'The board — what we found and what state it is in.' },
  { path: '/api/proposals', method: 'GET', scopes: ['proposals:read'], window: 'none', what: 'Changes waiting for a person to approve them.' },
  { path: '/api/replays', method: 'GET', scopes: ['replays:read'], window: 'none', what: 'The session recordings held for this workspace, newest first.' },
  { path: '/api/connections', method: 'GET', scopes: ['workspaces:read'], window: 'none', what: 'Which third-party accounts this workspace has connected, and whether each one is still working.' },
  { path: '/api/install-verify', method: 'GET', scopes: ['workspaces:read'], window: 'none', what: 'Whether the tracking snippet is sending — measured from events we received, not from the file we pushed.' },
  { path: '/api/memory', method: 'GET', scopes: ['memory:read'], window: 'none', what: 'What this workspace already concluded — prior findings with the receipt behind each, decisions, preferences, and questions nobody answered. Read it before deriving any of it again.' },
  // THE SEO READS (2026-08-25). All free reads of stored pulls — none of these
  // can reach the provider or spend anything; the paid actions stay behind the
  // owner-gated SEO surface.
  { path: '/api/seo/rank', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Where this site ranks for its tracked keywords, per market, with per-keyword history. From stored rank checks.' },
  { path: '/api/seo/keywords', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The keyword research already on file — volume, difficulty, CPC, intent, trend. Re-reading buys nothing.' },
  { path: '/api/seo/competitors', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Who competes with this site in search, and who actually appeared on its result pages this month.' },
  { path: '/api/seo/backlinks', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Backlink snapshots over time, and the newest link-gap: domains linking to rivals but not here.' },
  { path: '/api/seo/audit', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The newest technical crawl, joined to four weeks of measured per-page sessions.' },
  { path: '/api/seo/ai', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Whether AI assistants mention this site, per platform and per tracked question.' },
  // THE SEO ROOM'S READS (2026-10-07). Stored rows only; none reaches the provider or a model.
  { path: '/api/seo/flow', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Where the automatic SEO chain stands: crawl, keywords, competitors, opportunities and briefs, with status, reason and counts.' },
  { path: '/api/seo/keyword', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'One search in detail: volume, difficulty, intent, position history beside rivals on the same dates, the mapped page, the stored top 10. ?keyword=…&market=…' },
  { path: '/api/seo/opportunities', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The ranked to-do list — competitor gaps, related searches, Search Console near-misses — each with one action, its page and reason. ?action=…&cursor=…' },
  { path: '/api/seo/sitemaps', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The site’s sitemaps as Search Console reports them (submitted, read by Google, processed with Google’s counts), whether the connection may submit, and the stored URL Inspection answers with a Search Console link per page. ?path=… re-checks one sitemap.' },
  { path: '/api/seo/brief', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The stored competitor page brief for one search: pages studied, the agreement checklist, keyword groups, suggestions. ?keyword=…' },
  { path: '/api/seo/agency-matrix', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Competitors across every site you are a member of, in one market, with scores. ?market=…' },
  // AGENT SURFACE S8 (D11, D12): one moment of a visit, and the Funnels and Paths pages' own reports.
  { path: '/api/replays/moment', method: 'GET', scopes: ['replays:read', 'sessions:read'], window: 'none', what: 'The 10 seconds either side of one moment of a visit: pages, clicked element labels, errors, typed lengths (never text). ?session_id=…&at=… or ?fingerprint=… or ?path=…&element=…' },
  { path: '/api/reports/funnel', method: 'GET', scopes: ['reports:read'], window: 'from-to', what: 'How many people did each funnel step after the one before, with median seconds between steps. ?funnel_id=… or ?steps=[{"event":"pageview"},…]&device=…' },
  { path: '/api/reports/page-heatmap', method: 'GET', scopes: ['sessions:read'], window: 'from-to', what: 'One page’s heatmap: the most-clicked elements with their labels, clicks and share, scroll reach, rage and dead clicks, and (with 30 clicks or more and a screenshot) the picture as base64 JPEG. ?path=/pricing&device=desktop|mobile' },
  { path: '/api/reports/page-flow', method: 'GET', scopes: ['reports:read'], window: 'from-to', what: 'Per page: views, went on, viewed again, left the site, visits started there, and the top pages before and after. ?path=…&limit=…' },
  { path: '/api/reports/attribution', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'from-to', what: 'Which channels earned the sales: each conversion shared out across the visits before it, by model (model=first|last|last_non_direct|linear|position|time_decay, or models=first,last,… for several from one read; model=session keeps the per-visit report), lookback=7|14|30|60|90, goal, first_purchase, group=platform|channel|source.' },
  { path: '/api/reports/conversion-paths', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'from-to', what: 'The top 20 channel paths buyers took before converting, with buyers, revenue, share and the converting visit ids; path-length and time-to-convert counts. Same lookback, goal, first_purchase and group as attribution, plus collapse.' },
  // CVL-388 S9: What to do.
  { path: '/api/todos', method: 'GET', scopes: ['board:read'], window: 'none', what: 'The site’s to-dos, one tab at a time (?tab=to_do|good_news|fixed|hidden, ?area=…), broken first, with the count per tab and whether a check is delayed.' },
  { path: '/api/todos/[id]', method: 'GET', scopes: ['board:read'], window: 'none', what: 'One to-do: what found it, its state, and the "Do it with your AI" text.' },
];

/**
 * The example call to put in front of someone who just minted a token with
 * `held`. Null when nothing in the table is reachable with those scopes —
 * which is the honest answer, and better than printing a line that 403s.
 *
 * Routes demanding NO scope are excluded as examples on purpose. `/api/whoami`
 * would match every possible tick-set including the empty one, so it would
 * always win and the owner would never be shown a line that reads their own
 * data — which is the question the example is there to answer.
 */
export function exampleRouteFor(held: readonly string[]): PatRoute | null {
  return (
    PAT_ROUTES.find(
      (route) => route.scopes.length > 0 && route.scopes.every((scope) => held.includes(scope)),
    ) ?? null
  );
}

export interface InstallLine {
  /** The absolute URL the example calls. */
  url: string;
  /** The header value, exactly as the curl line carries it. */
  header: string;
  /** The copyable line. */
  curl: string;
}

/**
 * The copyable install line for a freshly minted token.
 *
 * Composed here rather than in the JSX so a test can take the exact `header`
 * this produces, present it to the exact `route`, and assert the answer is not
 * a refusal — which `allowlist.test.ts` does with a real minted credential.
 *
 * `from` IS PART OF THE EXAMPLE, not decoration. An omitted `from` means all
 * time, so a check written from a line without it compares against lifetime
 * numbers and reads green forever. Handing an owner that exact line while
 * warning about it three cards away is the failure the voice law names — say
 * the limit in the same breath. A route that takes no range gets no `from`,
 * because inventing a parameter it ignores teaches the opposite lesson.
 */
export function installLine(
  origin: string,
  token: string,
  route: PatRoute,
  fromIso: string,
): InstallLine {
  const query = route.window === 'none' ? '' : `?from=${fromIso}`;
  const url = `${origin}${route.path}${query}`;
  const header = `Bearer ${token}`;
  return {
    url,
    header,
    curl: `curl -s "${url}" \\\n  -H "Authorization: ${header}"`,
  };
}
