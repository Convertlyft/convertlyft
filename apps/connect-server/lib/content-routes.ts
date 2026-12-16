import type http from 'node:http';
import { createHash } from 'node:crypto';
import type { PgDriver } from './connections-store.ts';
import type { EnvMap } from './config.ts';
import type { RequireRole } from './authz.ts';
import { crawlPages, latestCrawl } from '../../../packages/db/src/spider-crawl.ts';
import { isCrawlPage } from '../../../packages/db/src/page-types/path-key.ts';
import { draftContent, listDrafts, readDraft, type DraftRow } from './content-draft.ts';
import { openFixPr, type PullRequestClient, type RepoTarget } from './repo-pr.ts';
import { asDbDriver } from './ask-tools.ts';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub.ts';

/**
 * THE SEO CONTENT TAB'S ROUTES (Grow → SEO → SEO content), and the push that
 * turns a draft into a draft pull request — the "push PR layer" the product
 * describes and the content lane did not have.
 *
 *   GET  /connect/content/pages  ?ws         the newest crawl's pages, each
 *                                            with what it needs (its findings)
 *   GET  /connect/content/list   ?ws         drafts written for this site
 *   POST /connect/content/draft  {ws, path}  write, check and store one draft
 *   POST /connect/content/push   {ws, id}    open a draft pull request adding
 *                                            content/<slug>.md to the repo
 *
 * Reads are member-gated like the rest of the dashboard; the two writes are
 * owner-gated because one spends and the other commits to the customer's
 * repository under our App's installation token. The push goes through
 * `openFixPr` under the `content-page` rule, which is the same seam every
 * other proposed change goes through: the diff guard judges the file, a
 * branch that exists means "already open", and a person merges — never us.
 */

export const CONTENT_ROUTE_PATHS = [
  '/connect/content/pages',
  '/connect/content/list',
  '/connect/content/draft',
  '/connect/content/push',
  '/connect/content/withdraw',
  '/connect/content/dismiss',
  // TWO SEGMENTS UNDER /connect, NOT THREE. It was `content/review/send`
  // until 420-vercel-rewrite-destinations went red: the `/connect/:path*`
  // rewrite lands on `connect/[provider]/[action].mjs`, which matches exactly
  // two, and every one of the other twenty-nine route literals in this server
  // is two deep. A third segment would have needed its own wrapper AND its own
  // deploy probe, to buy nothing a hyphen does not.
  '/connect/content/review-send',
] as const;

export interface ContentRouteDeps {
  env: EnvMap;
  store: PgDriver;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** The repository the workspace connected, with a client that can open a
   *  draft PR on it — or the refusal to send. Built by `server.ts` from the
   *  GitHub App vault the push route already uses. */
  repoFor: (ws: string) => Promise<{ client: PullRequestClient; target: RepoTarget } | { status: number; error: string }>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PATH = 512;
/** One window of the crawl, and the backstop on how many we will hold. The
 *  crawler caps a window at 500; the backstop is a runaway guard, not a
 *  product limit, and it is NAMED so a truncated read is a thing the caller
 *  knows about rather than a silent stop. */
const PAGE_WINDOW = 500;
const MAX_CRAWL_ROWS = 5_000;
/** A dismissal reason is a sentence, not an essay. Truncated rather than
 *  refused: losing the tail of a long note is better than losing the
 *  decision because the note was too long. */
const MAX_WHY = 500;

/** The whole crawl, a window at a time. Stops on an empty window as well as
 *  on the count, so a crawler that disagrees with itself ends the loop
 *  instead of spinning it. */
async function allCrawlPages(
  deps: ContentRouteDeps,
  ws: string,
  runId: string,
): Promise<{ total: number; rows: Awaited<ReturnType<typeof crawlPages>>['rows'] }> {
  const rows: Awaited<ReturnType<typeof crawlPages>>['rows'] = [];
  let total = 0;
  for (let offset = 0; offset < MAX_CRAWL_ROWS; offset += PAGE_WINDOW) {
    // eslint-disable-next-line no-await-in-loop
    const window = await crawlPages(deps.env, {
      workspaceId: ws, runId, limit: PAGE_WINDOW, offset, fetchImpl: deps.fetchImpl,
    });
    total = window.total || total;
    if (window.rows.length === 0) break;
    rows.push(...window.rows);
    if (rows.length >= total) break;
  }
  return { total: total || rows.length, rows };
}

/** At most 120 characters, no quotes, no newlines — the same clamp the
 *  owner's own target phrase gets, on the path that claims to be measured. */
function cleanQueries(raw: unknown): Array<{ query: string; clicks: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ query: string; clicks: number }> = [];
  for (const row of raw.slice(0, 50)) {
    const query = typeof (row as { query?: unknown })?.query === 'string'
      ? String((row as { query: string }).query).replace(/["'\r\n]/g, ' ').trim().slice(0, 120)
      : '';
    if (query === '') continue;
    const clicks = Number((row as { clicks?: unknown })?.clicks);
    out.push({ query, clicks: Number.isFinite(clicks) ? clicks : 0 });
  }
  return out;
}

/**
 * The tracked searches with a reading, best position first — the SECOND link
 * in S21's target-keyword chain.
 *
 * The newest reading per keyword, across markets. A keyword the crawl never
 * found is left out rather than sorted to the end: it cannot be the phrase a
 * page is written for, because nothing shows this site for it.
 */
async function trackedKeywords(
  db: PgDriver,
  ws: string,
): Promise<Array<{ keyword: string; status: string; position: number }>> {
  // THE NEWEST READING PER KEYWORD, THEN FILTERED — not the newest reading
  // that happened to be ranked. Filtering first and taking `distinct on`
  // afterwards returns the last time a keyword ranked, which can be weeks
  // old while today's reading says it was not found at all: the lane would
  // then write a page for a phrase this site has since dropped out of.
  //
  // The market tuple is part of the key (location, language, device), so the
  // newest row is taken per keyword AND market and the best position across
  // [removed when published: a note that named a real site or a private business detail]
  return db.query(
    `select keyword, status, position from (
       select distinct on (keyword, location_code, language_code, device)
              keyword, status, position, run_date
         from seo_rank_intents
        where workspace_id = $1
        order by keyword, location_code, language_code, device, run_date desc
     ) newest
      where status = 'ranked' and position > 0
      order by position asc`,
    [ws],
  );
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  // CVL-446 #7b (limits-display-plan line 111): a draft's cost_usd is null for the owner under Pricing v2.
  res.end(JSON.stringify(scrubCredits(body)));
}

/* [removed when published: a note that named a real site or a private business detail]
 *  becomes home. Nothing but [a-z0-9-] survives, which is exactly what the
 *  `content-page` rule's path pattern admits. */
/**
 * A BRANCH NAME THAT IS READABLE AND CANNOT COLLIDE (S23).
 *
 * The readable part was truncated at 80 characters, and two collapses made
 * that worse than it sounds: `/a/b` and `/a-b` both became "a-b", and two
 * deep paths sharing a long prefix became the same string. A collision here
 * is not cosmetic — the push opens a branch per draft, so the second draft
 * either failed or landed on the first one's branch.
 *
 * So the readable stem keeps its 80 characters and a short digest of the
 * WHOLE path rides on the end. Same path, same slug; different path,
 * different slug, however late they differ.
 */
export function slugFor(path: string): string {
  const stem = path.toLowerCase().replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const digest = createHash('sha1').update(path).digest('hex').slice(0, 7);
  return `${stem === '' ? 'home' : stem.slice(0, 80)}-${digest}`;
}

/** The draft as one markdown document the site can take whole. Every line is
 *  a block that survived the grounding check; dropped blocks are not here. */
export function draftMarkdown(draft: DraftRow): string {
  const b = draft.blocks;
  const lines: string[] = ['---'];
  if (b.title) lines.push(`title: ${JSON.stringify(b.title)}`);
  if (b.description) lines.push(`description: ${JSON.stringify(b.description)}`);
  lines.push(`path: ${JSON.stringify(draft.path)}`, `source: ${JSON.stringify(draft.url)}`, '---', '');
  if (b.h1) lines.push(`# ${b.h1}`, '');
  for (const h of b.outline) lines.push(`${'#'.repeat(h.level)} ${h.text}`, '');
  if (b.faq.length) {
    lines.push('## Frequently asked', '');
    for (const f of b.faq) lines.push(`**${f.q}**`, '', f.a, '');
  }
  if (b.needs.length) {
    lines.push('<!-- What this page needed, from its crawl:', ...b.needs.map((n) => `  - ${n.finding}: ${n.change}`), '-->', '');
  }
  if (draft.json_ld) lines.push('```json', JSON.stringify(draft.json_ld, null, 2), '```', '');
  return lines.join('\n');
}

export async function handleContentRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: ContentRouteDeps,
): Promise<boolean> {
  const path = url.pathname;
  if (!(CONTENT_ROUTE_PATHS as readonly string[]).includes(path)) return false;
  const method = req.method ?? 'GET';

  if (path === '/connect/content/pages' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    const latest = await latestCrawl(asDbDriver(deps.store), ws);
    if (!latest) { json(res, 200, { crawl: null, pages: [] }); return true; }
    try {
      // EVERY PAGE THE CRAWL STORED (S23), not the first 200. A 300-page
      // site showed 200 with nothing saying so, and the pages an owner most
      // wants to write for — the deep ones — are the ones that fall off the
      // end. The crawler caps a window at 500, so this pages until its own
      // `total` is covered and stops on a window that returns nothing.
      const read = await allCrawlPages(deps, ws, latest.runId);
      // CVL-399 item 11: pages only — a file the crawl fetched (/llms.txt, /openapi.json) is neither listed nor counted.
      const pages = read.rows.filter(isCrawlPage);
      json(res, 200, {
        crawl: { run_id: latest.runId, status: latest.status, started_at: latest.startedAt },
        total: pages.length + Math.max(0, read.total - read.rows.length),
        pages: pages.map((r) => ({
          url: r.url,
          path: (() => { try { const u = new URL(r.url); return u.pathname + u.search; } catch { return r.url; } })(),
          status: r.statusCode,
          title: r.title ?? null,
          h1: r.h1 ?? null,
          description: r.description ?? null,
          words: r.wordCount ?? null,
          issues: r.issueCount ?? 0,
          worst: r.worstSeverity ?? null,
          indexable: Boolean(r.indexable),
        })),
      });
    } catch (err) {
      json(res, 502, { error: (err as Error).message });
    }
    return true;
  }

  if (path === '/connect/content/list' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    json(res, 200, { drafts: await listDrafts(deps.store, ws) });
    return true;
  }

  if (path === '/connect/content/draft' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    const pagePath = typeof body?.path === 'string' ? body.path.trim() : '';
    if (pagePath === '' || pagePath.length > MAX_PATH) { json(res, 400, { error: 'path is required' }); return true; }
    // THE OWNER CAN SWITCH THE TARGET PHRASE (S21). Sent with the request
    // rather than stored: it is a choice about this draft, and a stored one
    // would silently steer every later draft for the page too.
    const chosen = typeof body?.targetKeyword === 'string' ? body.targetKeyword.trim().slice(0, 120) : null;
    const tracked = await trackedKeywords(deps.store, ws);
    const out = await draftContent(
      { env: deps.env, store: deps.store, fetchImpl: deps.fetchImpl },
      {
        ws,
        path: pagePath,
        brief: body?.brief === true,
        targetKeyword: chosen,
        tracked,
        // CALLER-SUPPLIED, AND VALIDATED LIKE IT. The room passes the queries
        // it already has rather than this route opening a second connection
        // — but nothing here proves they came from Search Console, and the
        // same 120-character clamp the owner's own phrase gets must apply to
        // the path that claims the stronger evidence. Quotes and newlines go
        // too: the target phrase is interpolated into the SYSTEM message,
        // and a query that can close a quote can append instructions.
        gscQueries: cleanQueries(body?.gscQueries),
      },
    );
    if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
    json(res, 200, { draft: out.draft });
    return true;
  }

  // WITHDRAW AND DISMISS ARE DIFFERENT DECISIONS (S28), and neither deletes
  // the row. Withdraw takes back a proposal that is still live; dismiss says
  // no to it and records why, which is the only thing that stops the agent
  // suggesting the same fix again next week.
  if ((path === '/connect/content/withdraw' || path === '/connect/content/dismiss') && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    // A decision about a draft is a write, and it is the repo lane's write:
    // withdrawing closes a pull request that was opened on the owner's repo.
    const authz = await deps.requireRole(req, ws, 'repo_write');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
    if (!id) { json(res, 400, { error: 'id is required' }); return true; }
    const draft = await readDraft(deps.store, ws, id);
    if (!draft) { json(res, 404, { error: 'no such draft' }); return true; }

    if (path === '/connect/content/withdraw') {
      await deps.store.exec(
        `update content_drafts set status = 'withdrawn' where workspace_id = $1 and id = $2`,
        [ws, id],
      );
      // The PR is NOT closed from here. We opened it on the owner's
      // repository and he may have commits on it; closing someone's branch
      // out from under them is not ours to do silently. The row says
      // withdrawn and the link still points at the PR.
      json(res, 200, { status: 'withdrawn', prUrl: draft.pr_url ?? null });
      return true;
    }

    const why = typeof body?.why === 'string' && body.why.trim() !== ''
      ? body.why.trim().slice(0, MAX_WHY)
      : null;
    await deps.store.exec(
      `update content_drafts set dismissed_at = now(), dismiss_reason = $3 where workspace_id = $1 and id = $2`,
      [ws, id, why],
    );
    json(res, 200, { status: 'dismissed', why });
    return true;
  }

  // SEND FOR APPROVAL, CARRYING ONLY WHAT HE ACCEPTED (S22).
  //
  // The content draft queues its proposal in `drafted` the moment it is
  // written (S17), because a draft that exists nowhere is a draft nobody can
  // find. The review is where the owner decides which of those blocks are
  // real — so this drops the rest before the proposal goes to the queue. A
  // proposal carrying a block he rejected is a proposal that says he
  // approved it.
  if (path === '/connect/content/review-send' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    // The owner's approval, not a member's reading of it.
    const authz = await deps.requireRole(req, ws, 'repo_write');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    const proposalId = typeof body?.proposalId === 'string' && UUID_RE.test(body.proposalId) ? body.proposalId : null;
    if (!proposalId) { json(res, 400, { error: 'proposalId is required' }); return true; }

    const accept = Array.isArray(body?.accept)
      ? [...new Set(body.accept.filter((k: unknown) => typeof k === 'string' && k !== ''))] as string[]
      : [];
    // NOTHING ACCEPTED IS NOT A SEND. An empty proposal is a fix with nothing
    // in it, and asking an owner to approve one is worse than saying nothing.
    if (accept.length === 0) {
      json(res, 400, { error: 'Nothing was accepted, so there is nothing to send. The draft is unchanged.' });
      return true;
    }

    const owned = await deps.store.query<{ id: string; status: string }>(
      `select id, status from proposals where id = $1 and workspace_id = $2`,
      [proposalId, ws],
    );
    if (!owned[0]) { json(res, 404, { error: 'no such proposal' }); return true; }
    if (owned[0].status !== 'drafted') {
      json(res, 409, { error: 'That draft has already been sent. Nothing was changed.' });
      return true;
    }

    // HIS EDITS ARE HIS. A block he rewrote is the block that goes, not the
    // one the model wrote — and the edit is capped rather than refused,
    // because losing the tail of a long title is better than losing his
    // decision to a validation error.
    const edits = body?.edits && typeof body.edits === 'object' ? body.edits as Record<string, unknown> : {};
    for (const kind of accept) {
      const edited = edits[kind];
      if (typeof edited !== 'string' || edited.trim() === '') continue;
      await deps.store.exec(
        `update proposal_blocks set content = $3 where proposal_id = $1 and kind = $2`,
        [proposalId, kind, edited.trim().slice(0, 2000)],
      );
    }
    await deps.store.exec(
      `delete from proposal_blocks where proposal_id = $1 and not (kind = any($2::text[]))`,
      [proposalId, accept],
    );
    await deps.store.exec(
      `update proposals set status = 'queued_for_approval' where id = $1 and workspace_id = $2`,
      [proposalId, ws],
    );
    json(res, 200, { status: 'queued_for_approval', accepted: accept.length });
    return true;
  }

  if (path === '/connect/content/push' && method === 'POST') {
    // S18 — THE MARKDOWN FILE IS GONE, AND SO IS THIS ROUTE'S OLD JOB.
    //
    // It opened a pull request adding `content/<slug>.md`: a file the
    // customer's site does not read, in a format nothing renders, with
    // "Draft only. Nothing on the site changes until you merge." written under
    // it. That sentence was true and it was the defect — merging changed
    // nothing either, so an owner was handed a pull request for a file that
    // does not exist in his product.
    //
    // What replaces it is APPROVAL: `/connect/fixes/approve` on a repo-backed
    // site edits the route's real `metadata` export (or the layout above it
    // for a theme-level item) through `repo-apply.ts`, behind the
    // `seo-metadata` diff-guard rule, and reaches `applied` only after reading
    // the branch back.
    //
    // THE ROUTE STAYS AND ANSWERS 410, rather than disappearing. A deployed
    // dashboard still holds the old button; a 404 reads as "the server is
    // broken" and a 405 as "wrong verb", while 410 is the one status that
    // says this door is deliberately closed, and the body says where the work
    // went.
    // AUTH FIRST, STILL. A route that answers before checking the cookie tells
    // an anonymous caller which routes exist, and `content-routes.test.ts`'s
    // gate is right to fail a 410 that arrives ahead of the 401. Retiring a
    // door does not mean leaving it open.
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
    const authz = await deps.requireRole(req, ws, 'repo_write');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    json(res, 410, {
      error: 'gone',
      detail:
        'Pushing a draft as a markdown file has been removed: it wrote a file the site does not '
        + 'read. Approve the fix instead — on a repository-backed site that opens a draft pull '
        + 'request against the page\u2019s own title and description.',
    });
    return true;
  }

  json(res, 405, { error: 'method_not_allowed' });
  return true;
}
