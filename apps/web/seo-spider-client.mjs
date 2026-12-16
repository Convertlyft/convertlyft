// The SEO Spider transport — the provider that replaces DataForSEO's on_page
// for site audits.
//
// WHY THE SWAP HAPPENED AT ALL, since the incumbent worked: DataForSEO's
// on_page is `task_post` plus a poll. There is no wire to stream on, so the
// audit can only ever be a spinner that eventually becomes a table. The free
// SEO audit on the marketing site is built on watching a crawl work, and the
// paid audit gets the same live view from the same engine.
//
// WHAT DID NOT CHANGE: the shape. src/integration/convertlyft.ts in the spider
// emits DataForSEO's own on_page summary vocabulary, so `seo_audit_runs.summary`
// and `.pages` keep the field names src/dashboard/seo already renders. This
// file is a transport, not a translator — if a field needs renaming, it is
// renamed in the spider's adapter where the vocabulary is documented, never
// here, or the two ends drift the way this project's two crawl entry points
// once did.
//
// SINCE S7 IT READS THE CRAWLER'S OWN CONTRACT: `/api/crawl/status` for the
// run and its findings, `/api/crawl/native-pages` for every row. The
// DataForSEO-shaped endpoints are still served for convertlyft master, which
// has not moved yet; nothing here calls them.
//
// Credentials: SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN, resolved from
// the env map the caller passes (seo-guards.resolveEnv), never read from the
// file directly and never logged.

/**
 * The tenant every anonymous scan is stored under on the spider, and the ONLY
 * value a workspace-scoped read may not use for itself.
 *
 * A free scan is started by someone with no account, so it cannot be written
 * under a workspace that does not exist yet. Claiming one is therefore a
 * cross-tenant read, made ONCE, by a signed-in owner, against a scan id they
 * were shown — and the result is copied into their own workspace so nothing
 * afterwards has to read across the line again.
 */
export const PUBLIC_SCAN_TENANT = '__public_scan__';

/** Tenancy. The spider scopes every read by this header, so one workspace
 *  cannot be handed another's crawl — the same guarantee `workspace_id` gives
 *  on our side, enforced on theirs. */
const WORKSPACE_HEADER = 'x-workspace-id';

export class SpiderError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'SpiderError';
    this.status = status ?? null;
  }
}

export function spiderBase(env) {
  const raw = env?.SEO_SPIDER_BASE_URL ?? env?.SPIDER_BASE_URL ?? '';
  return String(raw).trim().replace(/\/+$/, '');
}

export function spiderToken(env) {
  return String(env?.SEO_SPIDER_CRAWLER_TOKEN ?? env?.CRAWLER_TOKEN ?? '').trim();
}

/** Both halves, or nothing. A base URL with no token would fail closed at the
 *  spider anyway; failing here keeps the caller's error honest. */
export function hasSpiderCredentials(env) {
  return Boolean(spiderBase(env) && spiderToken(env));
}

/** S40 — how a crawl was started. The spider stamps it on the run and the
 *  research corpus keeps it; a caller that does not say is recorded as
 *  'unknown', never guessed. */
const ORIGIN_HEADER = 'x-spider-origin';

/** Backlog 60: paths a site crawl never fetches. The same list as SKIP_PATH_PATTERNS in
 *  packages/db/src/spider-crawl.ts (an .mjs cannot import it); seo-crawl-scope.test.ts pins the two. */
export const SKIP_PATH_PATTERNS = Object.freeze(['/api/auth/*']);

// PT21 reaches /api/crawl/issue-pages through it (seo-audit-issue-types.mjs).
export { call as spiderCall };
async function call(env, pathname, { method = 'GET', ws, body, origin, timeoutMs = 30_000, answered = false } = {}) {
  const base = spiderBase(env);
  const token = spiderToken(env);
  if (!base || !token) throw new SpiderError('The SEO spider is not configured', null);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(base + pathname, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(ws ? { [WORKSPACE_HEADER]: String(ws) } : {}),
        ...(origin ? { [ORIGIN_HEADER]: origin } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    throw new SpiderError(
      err?.name === 'AbortError'
        ? `The crawler did not answer within ${Math.round(timeoutMs / 1000)}s`
        : 'The crawler could not be reached',
      null,
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }

  // S20 — a caller that must tell one refusal from another (409 "already
  // recorded" is a delivery, not a failure) takes the status and the parsed
  // body as they came. Still never the raw text.
  if (answered) return { status: res.status, body: json };

  if (!res.ok) {
    // The spider answers with `{ error }`. Never echo the raw body: it can
    // carry a crawled page's markup.
    const detail = typeof json?.error === 'string' ? json.error : `HTTP ${res.status}`;
    throw new SpiderError(detail, res.status);
  }
  if (json === null) throw new SpiderError('The crawler returned a body we could not read', res.status);
  return json;
}

/**
 * Start a crawl. Returns the run id, which is stored in
 * `seo_audit_runs.task_id` exactly where a DataForSEO task id used to sit —
 * nothing downstream has to learn a new column.
 *
 * S25 — `rules` is `crawlRulesConfig(...).config` (seo-custom-rules.mjs): the
 * site's `customExtract` / `customSearch` lists, already checked against the
 * crawler's door, or `{}` for a site with none — which sends exactly the body
 * this always sent. S28 adds the site's robots.txt and rewrite rules to it.
 *
 * S26 — `listUrls` is a list crawl: `checkUrlList(...).urls` (seo-url-list.mjs),
 * already checked. The crawler fetches exactly those and follows nothing, and
 * keeps the list on the run's config, which is how a list run is told apart
 * from a crawl of the site. Absent, the body is the one this always sent.
 *
 * S28 — `login` is THIS RUN'S login, out of the vault, in the crawler's
 * shape (seo-site-access.mjs checkSiteLogin). It travels BESIDE `config`,
 * never in it: the crawler stores its config on the run and mirrors it to the
 * research corpus, and holds the login in memory for this run only. It is in
 * the request body and nowhere else here — `call` never logs a body and never
 * echoes one back in an error. A list crawl carries it under the same rules.
 */
export async function startSpiderCrawl(env, { ws, url, maxPages, maxSeconds = crawlSeconds(maxPages), rules = {}, seoRender = null, gscSeeds = [], listUrls, login, skipModelCalls = false, priorityRun = null, verifiedOwner = false, lane = /** @type {'api' | 'background' | null} */ (null), checkFresh = false, read = null }) {
  const json = await call(env, '/api/crawl/start', {
    method: 'POST',
    ws,
    // The app's own audit action (seo-actions-audit.mjs), and the page-types job's list crawl (PT11).
    origin: 'app',
    // S20 — Search Console's pages ride BESIDE `config`, never inside it: the
    // crawler stores `config` with the run and returns it on every read, and
    // the seed list is for its engine only. Absent when there are none, which
    // is exactly the body this always sent. S26's list rides INSIDE `config`
    // on purpose: it is the run's definition and its marker. S28 — this run's
    // login rides beside it (see above).
    body: {
      url,
      config: {
        maxPages, ...(maxSeconds ? { maxSeconds } : {}), // CVL-872: over 500 pages, 8 hours (crawlSeconds); absent, the body as always
        ...rules,
        // Backlog 59: every stored row (redirects included) counts against the limit.
        strictPageLimit: true,
        // Backlog 60: a site crawl never fetches a sign-in endpoint as a page
        // (packages/db spider-crawl.ts SKIP_PATH_PATTERNS). A list crawl fetches exactly its list.
        ...(listUrls ? { listUrls } : { excludePatterns: [...new Set([...(Array.isArray(rules.excludePatterns) ? rules.excludePatterns : []), ...SKIP_PATH_PATTERNS])] }),
        // S19 — THE OWNER'S SWITCH, ONLY WHEN HE HAS SET IT. `renderJs: true`
        // loads every page in a browser and `false` none; absent, the crawler
        // renders its sample. `null` is never sent as `false`. NOT SENT AT
        // ALL WITH A LOGIN (S28): a browser holds no session, so the crawler
        // never renders a logged-in run and refuses one that asks (400).
        ...(typeof seoRender === 'boolean' && !login ? { renderJs: seoRender } : {}),
        ...(skipModelCalls ? { skipModelCalls: true } : {}), ...(verifiedOwner ? { verifiedOwner: true } : {}), ...(checkFresh ? { checkFresh: true } : {}), ...(read ? { purpose: 'read', render: read.render ?? 'never' } : {}), // PT11: no model calls; S43: owner verified; S17: Check now; CVL-461 S8: other sites' pages read (spider purpose 'read', render 'never' unless given; needs a spider with S8)
      },
      ...(gscSeeds.length > 0 ? { gsc: { seeds: gscSeeds } } : {}), ...(priorityRun ? { priority: { fromRun: priorityRun } } : {}), // S19: that run's layouts and problems first
      ...(login ? { login } : {}), ...(lane ? { lane } : {}), // CVL-461 S16: whose crawl (none: the owner's)
    },
    timeoutMs: 30_000,
  });
  if (!json?.runId) throw new SpiderError('The crawler accepted the request without returning a run id', null);
  return { runId: String(json.runId), maxPages: json?.config?.maxPages ?? maxPages };
}

/**
 * THE RUN, IN THE CRAWLER'S OWN WORDS (S7).
 *
 * `/api/crawl/status` carries the run row, both page counts, and the crawler's
 * own findings — its issue ids, its severities, the pages each one is about.
 * That is the contract the room renders from now; the on_page-shaped summary
 * it used to poll could only say what the provider it replaced could say.
 *
 * `run.status` is WIDER than the old `crawl_progress`: 'cancelled' and
 * 'interrupted' are both terminal, and a caller that treats anything other
 * than a running state as terminal needs no change.
 *
 * `limit=1` on the pages window because the rows come from the pager below —
 * this call is for the run and its findings, and /status re-sends its analysis
 * blob on every read.
 */
export async function spiderStatus(env, { ws, runId }) {
  return call(
    env,
    `/api/crawl/status?runId=${encodeURIComponent(runId)}&limit=1`,
    { ws, timeoutMs: 30_000 },
  );
}

// The link graph (S37) and templates (S18) readers live in their own module
// since S27 (this file was at its 500-line ceiling), re-exported unchanged.
export { linkGraphOf, templatesOf } from './seo-spider-readers.mjs';

// The schema checks the crawler records per page, as the types they detect.
const SCHEMA_CHECKS = { has_faq_schema: 'FAQPage', has_article_schema: 'Article', has_product_schema: 'Product', has_breadcrumb_schema: 'BreadcrumbList', has_organization_schema: 'Organization' };

/**
 * SEO room rebuild — one crawled page's FACTS for a brief: structure only
 * (title, meta, headings, word count, questions, schema types), never its text.
 * Two reads, as the crawler keeps words and checks apart.
 */
export async function spiderPageFacts(env, { ws, runId, url }) {
  const q = `runId=${encodeURIComponent(runId)}&url=${encodeURIComponent(url)}`;
  const [content, detail] = await Promise.all([
    call(env, `/api/crawl/content?${q}`, { ws, timeoutMs: 30_000 }).catch(() => null),
    call(env, `/api/crawl/page?${q}`, { ws, timeoutMs: 30_000 }),
  ]);
  const page = detail?.page ?? {};
  const headings = (content?.headings ?? []).filter((h) => h?.level >= 2 && h?.level <= 3).map((h) => String(h.text ?? '').trim()).filter(Boolean);
  const checks = page.checks ?? {};
  return {
    statusCode: Number(page.statusCode ?? content?.statusCode ?? 0),
    blockedByRobots: page.blockedByRobots === true,
    title: page.title ?? content?.title ?? null,
    meta: page.description ?? content?.description ?? null,
    h1: page.h1 ?? content?.h1 ?? null,
    headings,
    questions: headings.filter((h) => h.endsWith('?')),
    wordCount: typeof page.wordCount === 'number' ? page.wordCount : content?.wordCount ?? null,
    schemaTypes: Object.entries(SCHEMA_CHECKS).filter(([k]) => checks[k] === true).map(([, t]) => t),
  };
}

/**
 * Touch-ups #11 — one of the SITE'S OWN crawled pages as words: the only text
 * a draft body may take facts from (seo-draft-gate.mjs). Never a rival's page. CVL-750 S1: `markdown` adds ?format=markdown.
 */
export async function spiderPageText(env, { ws, runId, url, markdown = false, timeoutMs = 30_000 }) {
  const content = await call(env, `/api/crawl/content?runId=${encodeURIComponent(runId)}&url=${encodeURIComponent(url)}${markdown ? '&format=markdown' : ''}`, { ws, timeoutMs });
  return {
    title: content?.title ?? null,
    description: content?.description ?? null,
    h1: content?.h1 ?? null,
    headings: (content?.headings ?? []).map((h) => String(h?.text ?? '').trim()).filter(Boolean),
    text: typeof content?.text === 'string' ? content.text : '', ...(markdown ? { markdown: typeof content?.markdown === 'string' ? content.markdown : '', markdownTruncated: content?.markdownTruncated === true, lang: content?.lang ?? null, outOfScope: typeof content?.outOfScope === 'string' ? content.outOfScope : null, outOfScopeTruncated: content?.outOfScopeTruncated === true } : {}),
  };
}

/**
 * S20 — GOOGLE'S FACTS ABOUT A FINISHED RUN, delivered once.
 *
 * `{ status, body }` as the crawler answered, never thrown on a refusal: a 409
 * carrying `receivedAt` means the crawler already holds this run's facts (a
 * post whose answer was lost), which the caller treats as delivered. Every
 * other non-200 is the caller's to retry from the payload it stored.
 */
export async function postSpiderGoogleFacts(env, { ws, payload }) {
  return call(env, '/api/crawl/google-facts', { method: 'POST', ws, body: payload, timeoutMs: 60_000, answered: true });
}

/** The run's Google facts as the crawler reads them back: each check measured
 *  or abstained with its reason, and the orphans with search traffic. */
export async function spiderGoogleFacts(env, { ws, runId }) {
  return call(env, `/api/crawl/google-facts?runId=${encodeURIComponent(runId)}`, { ws, timeoutMs: 30_000 });
}

/**
 * CRAWLER S21 — THE RUN'S SCORE, AS THE CRAWLER COMPUTED IT.
 *
 * The score is the crawler's: it computes the overall, the four pillars and
 * the fix-first list, versioned with its catalogue, and this app renders what
 * it was handed and computes nothing (the epic's seam table: "the room's
 * number equals the spider's for the same run"). So the object is kept WHOLE,
 * by name — never re-derived, never re-rounded — and only when it carries the
 * contract this app knows how to render. Anything else is null: "not scored",
 * which the room says, rather than a half-read number.
 */
export const SCORE_CONTRACT = 'pillar-score-1';
export function scoreOf(status) {
  const score = status?.score;
  if (!score || typeof score !== 'object' || score.contract !== SCORE_CONTRACT) return null;
  if (!score.overall || typeof score.overall.display !== 'string' || !score.pillars) return null;
  return score;
}

/** The run's score alone (GET /api/crawl/score), re-read after Search
 *  Console's click weights reach the crawler (S20), which scores the run once
 *  more with them. Null on any refusal: the stored score then stays. */
export async function spiderScore(env, { ws, runId }) {
  const res = await call(env, `/api/crawl/score?runId=${encodeURIComponent(runId)}`, { ws, timeoutMs: 30_000, answered: true });
  return res?.status === 200 ? scoreOf(res.body) : null;
}

/** S27 — one page of the findings that changed between two crawls (GET
 *  /api/crawl/changes), with the status: a 409 names why the two are not
 *  compared, which is an answer and not a failure. */
export async function spiderChanges(env, { ws, base, head, after = null }) {
  const q = `base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}${after ? `&after=${encodeURIComponent(after)}` : ''}`;
  return call(env, `/api/crawl/changes?${q}`, { ws, timeoutMs: 60_000, answered: true });
}

/**
 * CRAWLER S38 — THE RUN'S AGENT LEVEL AND HEALTH, AS THE CRAWLER COMPUTED THEM.
 *
 * Same rule as the score: the crawler computes the level L0–L4, the health per
 * adopted pillar and the answer to each of the 103 checks, and this app keeps
 * the assessment WHOLE, by name, only under the contract it renders. The rest
 * of the report (the probes, whose rows quote the site's own files) is not
 * kept: the room reads none of it.
 *
 * Never throws and never holds a crawl back: the reason travels instead, so
 * the room says which of three things is true — the crawler has no report for
 * this run (409), it has one without an assessment this app can read, or the
 * read failed — and none of them reads as a clean result.
 */
export const AGENT_ASSESSMENT_CONTRACT = 'agent-assessment-1';
export function agentReadinessOf(res) {
  // 409: the run has no report. 404: the crawler does not hold the run any
  // more (or never did for this tenant). Both are final; only our own
  // transport weather is "unread", and only that is read again.
  if (res?.status === 409 || res?.status === 404) return { assessment: null, reason: 'no-report' };
  if (res?.status !== 200) return { assessment: null, reason: 'unread' };
  const body = res.body;
  const assessment = body?.assessment;
  if (!assessment || typeof assessment !== 'object' || assessment.contract !== AGENT_ASSESSMENT_CONTRACT) {
    return { assessment: null, reason: 'no-assessment' };
  }
  return {
    assessment,
    pagesConsidered: Number.isFinite(body.pagesConsidered) ? body.pagesConsidered : null,
    generatedAt: typeof body.generatedAt === 'string' ? body.generatedAt : null,
    reason: null, ...(typeof body.siteProbes?.checkedAt === 'string' ? { checkedAt: body.siteProbes.checkedAt, reused: typeof body.siteProbes.fromRun === 'string' } : {}), // CVL-461 S17: when the site's probes were sent
  };
}

export async function spiderAgentReadiness(env, { ws, runId, timeoutMs = 30_000 }) {
  try {
    return agentReadinessOf(await call(
      env, `/api/crawl/agent-readiness?runId=${encodeURIComponent(runId)}`, { ws, timeoutMs, answered: true },
    ));
  } catch {
    return agentReadinessOf(null);
  }
}

/** One window of native rows. `limit` is capped at 1,000 by the crawler. */
export async function spiderNativePage(env, { ws, runId, limit = 500, offset = 0 }) {
  return call(
    env,
    `/api/crawl/native-pages?runId=${encodeURIComponent(runId)}&limit=${limit}&offset=${offset}`,
    { ws, timeoutMs: 60_000 },
  );
}

/** How many rows one crawl may store. A crawl is capped at 5,000 pages (CVL-872)
 *  and far below that on the free scan, so this is a backstop
 *  against a runaway rather than a product limit — and it is NAMED, so a row
 *  that is not stored is a thing the caller knows about rather than a silent
 *  truncation.
 *
 *  S50: since a crawl's rows stay on the crawler, this bounds what one READER
 *  takes in one go (the owner's room, the logs view, the weekly digest), never
 *  what a crawl may hold: the expert grid and the issue tables page through
 *  every row instead (spiderRowsPage). */
export const MAX_STORED_ROWS = 5_000;

// S50 — what one rows request may ask for, in its own module for the file
// ceiling; re-exported so importers and test mocks keep reading it here.
import { ROW_QUERY_KEYS, ROWS_PAGE_MAX, rowQuery } from './seo-row-query.mjs'; import { crawlSeconds } from './seo-crawl-defaults.mjs'; // CVL-872 (file ceiling)
export { ROW_QUERY_KEYS, ROWS_PAGE_MAX, rowQuery };

/**
 * S50 — ONE PAGE OF A RUN'S ROWS, filtered, sorted and paged ON THE CRAWLER.
 *
 * The room no longer holds a crawl's rows: Convertlyft keeps the summary and
 * the findings, and a reader asks for one page at a time — at most
 * ROWS_PAGE_MAX rows, plus `next`, the crawler's cursor for the page after it
 * (null on the last). The order is keyset over the crawler's own row ids, so
 * page N read twice is the same rows in the same order.
 *
 * Under THIS workspace's tenant, always: the crawler answers a run that is not
 * the workspace's exactly as one that does not exist (404).
 */
export async function spiderRowsPage(env, { ws, runId, query }) {
  const qs = new URLSearchParams(query ?? undefined);
  qs.set('runId', String(runId));
  return call(env, `/api/crawl/rows?${qs.toString()}`, { ws, timeoutMs: 30_000 });
}

/**
 * S23 — TWO CRAWLS, COMPARED ON THE CRAWLER: `pair=1` asks only whether they
 * may be (409 when the two key their URLs differently, S6); `issue` + `change`
 * asks for ONE PAGE of the pages a finding left or reached between them, at
 * most ROWS_PAGE_MAX, with the crawler's cursor. Never the whole diff, which
 * is every page of both crawls in one response. Under THIS workspace's tenant.
 */
export async function spiderCompare(env, { ws, query }) {
  return call(env, `/api/crawl/compare?${new URLSearchParams(query ?? undefined).toString()}`, { ws, timeoutMs: 30_000 });
}

/** S50 — the finished runs the crawler holds for workspaces, older than a
 *  day: ids and tenants only (GET /api/crawl/retention?held=1, operator). */
export async function spiderHeldRuns(env) {
  return call(env, '/api/crawl/retention?held=1&olderThanHours=24', { timeoutMs: 60_000 });
}

/** S50 — a workspace's own delete of one of its runs: the crawler tombstones
 *  the research corpus run first and refuses (503) if it cannot. CVL-461 S7: `reason` goes in its deletion log (it checks the phrase). */
export async function spiderDeleteRun(env, { ws, runId, reason }) {
  return call(env, `/api/crawl/runs/${encodeURIComponent(runId)}${typeof reason === 'string' ? `?reason=${encodeURIComponent(reason)}` : ''}`, { method: 'DELETE', ws, timeoutMs: 60_000, answered: true });
}

/**
 * S50 — the rows of one crawl, up to `max`, for a reader that needs them all
 * at once (the owner's room, the logs view, the weekly digest). One page per
 * request, following the crawler's cursor; never a second copy kept anywhere.
 * `truncated` when the crawl holds more than `max` — said, never hidden.
 */
export async function spiderRowsUpTo(env, { ws, runId, max = MAX_STORED_ROWS }) {
  const rows = [];
  let total = 0;
  let after = null;
  for (;;) {
    const query = new URLSearchParams({ limit: String(Math.min(ROWS_PAGE_MAX, max - rows.length)) });
    if (after) query.set('after', after);
    const page = await spiderRowsPage(env, { ws, runId, query });
    const batch = Array.isArray(page?.rows) ? page.rows : [];
    if (Number.isFinite(Number(page?.total))) total = Number(page.total);
    rows.push(...batch);
    after = typeof page?.next === 'string' && page.next !== '' ? page.next : null;
    // An empty page, a missing cursor or the bound ends it: a crawler that
    // disagrees with its own count cannot spin this.
    if (!after || batch.length === 0 || rows.length >= max) break;
  }
  return { rows, total, truncated: total > rows.length };
}

/**
 * EVERY ROW, not the first hundred.
 *
 * The old reader asked for one window of 100 and stored that, so a crawl of
 * 150 pages was a room showing 100 with nothing saying so — and "0 pages with
 * this finding" for anything the other 50 carried. It pages until the
 * crawler's own `total` is covered.
 *
 * It stops on a window that returns nothing, so a crawler that disagrees with
 * its own count cannot spin this forever, and at `MAX_STORED_ROWS`, which it
 * reports rather than hides.
 */
export async function spiderAllNativeRows(env, { ws, runId, pageSize = 500 }) {
  const rows = [];
  let total = 0;
  let documents = 0;
  let site = [];
  let truncated = false;
  // OFFSET ADVANCES BY WHAT CAME BACK, not by what was asked for. A window
  // that answers short — the crawler's own cap, a row deleted mid-read —
  // would otherwise leave a hole and the next window would start past it:
  // the same "100 of 150" failure this function exists to remove, reached
  // from a different direction.
  for (;;) {
    // OFFSET IS WHAT WE HAVE, not a multiple of what we asked for. A window
    // that answers short — the crawler's own cap, a row deleted mid-read —
    // would otherwise leave a hole and the next window would start past it.
    const window = await spiderNativePage(env, { ws, runId, limit: pageSize, offset: rows.length });
    const reported = Number(window?.total);
    if (Number.isFinite(reported)) total = reported;
    documents = Number(window?.documents ?? documents ?? 0);
    if (Array.isArray(window?.site)) site = window.site;
    const batch = Array.isArray(window?.rows) ? window.rows : [];
    rows.push(...batch);
    // AN EMPTY WINDOW IS THE ONLY THING THAT MEANS "no more". A SHORT one
    // does not: a crawler may answer three of a five-hundred-row window from
    // its own cap, and stopping there leaves the rest of the crawl unread —
    // which is the "100 of 150" failure this function exists to remove.
    // Stopping on the count alone is the other half of the same trap: a
    // payload that omits `total` would end the loop after one window.
    if (batch.length === 0) break;
    if (total > 0 && rows.length >= total) break;
    if (rows.length >= MAX_STORED_ROWS) { truncated = true; break; }
  }
  // AND A SHORT READ IS REPORTED. Storing fewer rows than the crawler says it
  // has, with nothing saying so, is a room quietly showing part of a crawl.
  if (total > 0 && rows.length < total) truncated = true;
  return { rows, total, documents, site, truncated };
}
