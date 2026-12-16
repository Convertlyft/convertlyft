import type { ApiScope } from '@convertlyft/db';
import type { ReadScope } from './principal';

/**
 * THE PAT-REACHABLE ROUTE ALLOWLIST (CVL-176 / S5).
 *
 * Every route a personal access token can reach, and the scopes it demands.
 * CVL-176 requires this published in `docs/API.md`; it lives here rather than
 * only in the markdown because two live consumers need the same list:
 *
 *   - the settings surface, which builds the copyable install line from the
 *     scopes the owner actually ticked. A line that would 401 or 403 is a
 *     defect by the ticket's own criterion, so the example route is CHOSEN
 *     from this table rather than hardcoded.
 *   - `213-pat-route-allowlist.test.ts`, which walks `app/api/**\/route.ts`
 *     and fails when a route gates on `authenticateReader`/`resolveReportScope`
 *     and is not listed here, or is listed with a scope its file never names.
 *     A list a human maintains by memory is a list that is wrong within a
 *     week; this one goes red instead.
 *
 * TYPE-ONLY IMPORT, deliberately. A `'use client'` component reads this table,
 * and a VALUE import from the db barrel drags `pg` into the browser bundle and
 * breaks `next build` while typecheck stays green — the trap `quota-ceilings.ts`
 * documents. `import type` is erased, so this file is safe on both sides.
 */
export interface PatRoute {
  /** As published. Dynamic segments keep their bracket form. */
  path: string;
  method: 'GET';
  /** EVERY one must be held — `resolvePrincipal` enforces the conjunction. */
  scopes: readonly ReadScope[];
  /**
   * WHAT THIS ENDPOINT DOES WITH A TIME RANGE. Three genuinely different
   * answers, and publishing one blanket promise for all of them was a defect:
   * a caller told that `window_handle` pins a window, who then sends it to a
   * `from-to` route, gets a silently recomputed `to` — the exact drift the
   * handle exists to prevent.
   *
   *   sealed   `resolveReportScope`: reads `window_handle`, echoes the full
   *            window with `data_complete_through`, and refuses a bad handle.
   *   from-to  reads plain `from`/`to`. No handle, no completeness boundary.
   *   none     takes no time range at all. Its answer is all time, always.
   */
  window: 'sealed' | 'from-to' | 'none';
  /** Plain language, for an owner reading the settings page. */
  what: string;
}

/**
 * CVL-331 — THE WRITE HALF, kept as its own list rather than folded into the
 * one above.
 *
 * `PatRoute` pins `method: 'GET'` on purpose: `PAT_ROUTES` is the READER
 * allowlist, the settings page builds a copyable read example from it, and
 * `213` derives its membership from routes gating on a reader seam. Widening it
 * would blur "what a read token reaches" with "what a write token can do", and
 * the ticket's own criterion 2 says not to.
 *
 * WHY IT HAD TO EXIST. `POST /api/memory` gates on
 * `resolvePrincipal(['memory:write'])` — a credential can call it — and it
 * appeared in NO machine-readable list. `213` did not catch that because it
 * compares PATHS, and `/api/memory` is published for its GET; the method is
 * what was missing. Meanwhile CVL-306 taught the capability manifest to
 * advertise `writes.scopes`, which now includes `memory:write` — so the
 * document said a credential may write and named nowhere to do it.
 *
 * DELETE on the same file is NOT here and must not be: it gates on
 * `authorizeSessionWorkspace('owner')`, a browser session, and publishing it
 * would tell a credential it can call something it cannot.
 */
export interface PatWriteRoute {
  path: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** EVERY one must be held, same conjunction `resolvePrincipal` enforces — except POST
   *  /api/tools/[name], which serves several tools and gates each on its own one of these. */
  scopes: readonly ApiScope[];
  /** Plain language, for an owner reading the settings page. */
  what: string;
}

export const PAT_WRITE_ROUTES: readonly PatWriteRoute[] = [
  {
    path: '/api/memory',
    method: 'POST',
    scopes: ['memory:write'],
    what: 'Append one row to this workspace’s decision ledger — a finding, a decision, a preference or a question. It records what you concluded; it changes no measurement.',
  },
  {
    // Added when the scheduler moved off a single platform-wide env bearer onto
    // a per-workspace PAT (2026-08-27). It has always been credential-reachable;
    // what changed is that the credential now names the workspace, so it belongs
    // in a published list rather than in one route's header.
    path: '/api/operator/run',
    method: 'POST',
    scopes: ['operator:run'],
    what: 'Start today’s run for this workspace, or attach to the one already going. It queues the work; the worker does it. The workspace comes from the token, and a run only starts if this workspace has a schedule.',
  },
  {
    // The API twin of `cvl_ask` (2026-09-01). Measured 404 on production while
    // the chat and — after the catalogue bridge — the MCP door ran the same
    // engine. Same ceiling, same citation gate, same stored row.
    path: '/api/ask',
    method: 'POST',
    scopes: ['operator:run'],
    what: 'One conversational turn with this workspace’s agent: it reads the stored measurements and answers in plain English where every figure is a citation. Spends against the daily ceiling. Pass conversation_id from a previous answer to continue a thread.',
  },  {
    // The crawl API (2026-10-06). Any public site, free, capped per workspace.
    path: '/api/crawl',
    method: 'POST',
    scopes: ['crawl:run'],
    what: 'Start a crawl of any public site: {"url": "https://example.com", "limit": 100, "depth": 3, "mode": "full"|"links", "render": "auto"|"always"|"never", "webhook": "https://…"}. Answers 202 with crawl_id. Obeys robots.txt, never fetches private addresses, runs no AI on the pages. One running per workspace (an SEO-tab crawl counts), 500 pages per crawl, and failed pages (4xx, 5xx, timeouts) do not count against the 500; past a limit, a 429 names the bucket. Send an Idempotency-Key header to make a retry safe: the same key and body within 24 hours answer the first 202 again and start no second crawl; the same key with a different body is a 422.',
  },
  {
    // Backlog #98: the MCP answer to cvl_crawl_start never carries the signing secret.
    path: '/api/crawl/[id]/webhook-secret',
    method: 'POST',
    scopes: ['crawl:run'],
    what: 'A new signing secret for a crawl this workspace started with a webhook, shown once; the previous one stops verifying. The MCP answer to cvl_crawl_start never carries the secret, so a model does not read it.',
  },
  {
    path: '/api/tools/[name]',
    method: 'POST',
    // ONE OF the two, per tool (CVL-388 S9): each tool is gated on its own, never the other.
    scopes: ['seo:write', 'board:write'],
    what: 'By tool name, arguments as a JSON body. The SEO room’s writes that buy nothing (opt-in seo:write): cvl_seo_track_keywords, cvl_seo_untrack_keywords, cvl_seo_set_competitor_state, cvl_seo_opportunity_track, cvl_seo_set_keyword_money, cvl_seo_map_keyword_page, cvl_seo_add_keywords, also reachable as POST /api/seo/<action>. And the owner’s mark on a to-do, and adding a to-do of their own to What to do (opt-in board:write): cvl_todo_mark and cvl_todo_add, each a preview unless the body says "dry_run": false. Nothing on the site changes and nothing is bought.',
  },
];

export const PAT_ROUTES: readonly PatRoute[] = [
  {
    // ANY CATALOGUE READ, BY NAME (2026-09-02). The scope set is the tool's
    // own, so this row publishes none — the allowlist's rule for a route whose
    // demand is not a fixed list. `lib/tool-route.ts` says why one route
    // serves them all and which declared mirrors redirect here.
    path: '/api/tools/[name]',
    method: 'GET',
    scopes: [],
    window: 'none',
    what: 'Any read tool of the catalogue, by its name — the same reading the MCP door serves, as JSON. Arguments ride the query string; ?fields= narrows the payload.',
  },
  { path: '/api/reports/kpi', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'sealed', what: 'The headline numbers — sessions, conversion, revenue, LCP.' },
  { path: '/api/reports/attribution', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'sealed', what: 'Which sources and campaigns the conversions came from.' },
  { path: '/api/reports/conversion-paths', method: 'GET', scopes: ['sessions:read', 'reports:read'], window: 'sealed', what: 'The paths buyers took through your traffic sources before buying, with the visits to watch.' },
  { path: '/api/reports/behavior', method: 'GET', scopes: ['sessions:read'], window: 'sealed', what: 'What people did on the page.' },
  { path: '/api/reports/paths', method: 'GET', scopes: ['sessions:read'], window: 'sealed', what: 'The routes people take through the site.' },
  { path: '/api/reports/vitals', method: 'GET', scopes: ['reports:read'], window: 'sealed', what: 'Core Web Vitals as your visitors measured them.' },
  { path: '/api/reports/errors', method: 'GET', scopes: ['issues:read', 'sessions:read'], window: 'sealed', what: 'Grouped JavaScript errors and the crash-free rate.' },
  { path: '/api/reports/heatmap', method: 'GET', scopes: ['replays:read', 'sessions:read'], window: 'sealed', what: 'Click and pointer density for one page.' },
  { path: '/api/funnels', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Which funnels this site has — the ids the three funnel reports below require.' },
  { path: '/api/funnel-report', method: 'GET', scopes: ['reports:read'], window: 'from-to', what: 'Stage-by-stage funnel counts.' },
  { path: '/api/funnel-report/drilldown', method: 'GET', scopes: ['sessions:read'], window: 'from-to', what: 'The sessions behind one funnel stage.' },
  { path: '/api/funnel-report/filter-values', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'The source and campaign values available to filter on.' },
  { path: '/api/sessions-summary', method: 'GET', scopes: ['sessions:read'], window: 'none', what: 'Session counts. All time — this one takes no range at all.' },
  { path: '/api/sessions/search', method: 'GET', scopes: ['sessions:read'], window: 'from-to', what: 'The sessions that match a question, with the id each one is read by. An argument outside the documented filter set is a 400 that names it.' },
  { path: '/api/issues', method: 'GET', scopes: ['issues:read'], window: 'none', what: 'The issue queue.' },
  { path: '/api/board', method: 'GET', scopes: ['board:read'], window: 'from-to', what: 'The board — what we found and what it is worth. Errors are ranked over from/to, the last 30 days when omitted.' },
  { path: '/api/changes', method: 'GET', scopes: ['changes:read'], window: 'none', what: 'Changes shipped on the site, with their markers.' },
  { path: '/api/digest', method: 'GET', scopes: ['reports:read'], window: 'none', what: "The digest a person would have been emailed." },
  { path: '/api/events/stream', method: 'GET', scopes: ['sessions:read'], window: 'none', what: 'Live events, server-sent. It does not end — read it as a stream, not with curl.' },
  { path: '/api/memory', method: 'GET', scopes: ['memory:read'], window: 'none', what: 'What this workspace already concluded — prior findings with the receipt behind each, decisions, preferences, and questions nobody answered. Read it before deriving any of it again.' },
  { path: '/api/r/[receipt_id]', method: 'GET', scopes: [], window: 'none', what: 'Re-read a past answer by its receipt id. Needs whatever scopes the original call needed.' },  { path: '/api/crawl/[id]', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'Where a crawl this workspace started stands, and a page of its rows: url, status, title, words, findings. ?limit= ?offset= page them; ?format=jsonl answers one JSON object per line.' },
  { path: '/api/crawl/[id]/page', method: 'GET', scopes: ['reports:read'], window: 'none', what: 'One crawled page (?url=): its main content as Markdown, headings and links. ?screenshot=1 answers the page as a browser draws it, image/jpeg.' },
];

/**
 * The example call to put in front of someone who just minted a token with
 * `held`. Null when nothing in the table is reachable with those scopes —
 * which is the honest answer, and better than printing a line that 403s.
 *
 * `/api/r/[receipt_id]` is excluded as an example: its scopes are the ORIGINAL
 * call's, decided per receipt, so it can neither be matched against `held` nor
 * pasted without a receipt id somebody does not have yet.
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
 * CVL-176: "the copyable install lines carry the `Authorization` header — a
 * line that would 401 is a defect." Composed here rather than in the JSX so a
 * test can take the exact `header` this produces, present it to the exact
 * `route`, and assert the answer is not a refusal. `212-token-routes.test.ts`
 * does precisely that with a real minted credential.
 *
 * The origin is the caller's own — passed in from `window.location.origin` on
 * the surface — so a preview deployment hands out a line that reaches the
 * preview, the same reason `CopyInviteLink` reads it from the browser.
 */
export function installLine(
  origin: string,
  token: string,
  route: PatRoute,
  fromIso: string,
): InstallLine {
  // `from` IS PART OF THE EXAMPLE, not decoration. `docs/API.md` §4 calls an
  // omitted `from` "the one that bites": it means all time, so a CI check
  // written from a line without it asserts against lifetime numbers on a green
  // build. Handing an owner that exact line while warning about it three cards
  // away is the failure the voice law names — say the limit in the same breath.
  // A route that takes no range gets no `from`, because inventing a parameter
  // it ignores teaches the opposite lesson.
  const query = route.window === 'none' ? '' : `?from=${fromIso}`;
  const url = `${origin}${route.path}${query}`;
  const header = `Bearer ${token}`;
  return {
    url,
    header,
    curl: `curl -s "${url}" \\\n  -H "Authorization: ${header}"`,
  };
}
