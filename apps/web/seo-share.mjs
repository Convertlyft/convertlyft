// SHARE ONE CRAWL'S SEO REPORT BY LINK (SEO-1 story 30) — `/seo/shares` and
// the public read behind `/r/<token>`.
//
//   GET  /seo/shares?ws=<id>                       the workspace's live links
//   GET  /seo/shares?ws=<id>&made=1&before=<c>?    every link made, any seat (seo-reports-made.mjs)
//   POST /seo/shares?ws=<id> {action:'create', runId, includeClickWeightedScore?,
//                             expiresInDays?, password?}
//                                                   -> {id, path, runId, expiresAt, ...}
//   POST /seo/shares?ws=<id> {action:'revoke', id}     -> {revoked: true}
//   GET  /api/seo-report/<token>   (staging/api/seo-report/[token].mjs)  -> the report, or 401 / 404
//   POST /api/seo-report/<token> {password}                              -> the report, or 401 / 404 / 429
//
// THE OWNER, AND ONLY FOR THEIR OWN CRAWL. Every /seo/shares call passes the
// role gate at `owner` before it reads a byte of the body: a link is the one
// way this product's data leaves the workspace to somebody with no account,
// so it is the owner's call, like a token or billing (DESIGN.md §7.2). The
// staging wrapper has already required a session, membership and a
// same-origin request. The workspace is in every statement's WHERE, and the
// table's own reference ties a link to its run AND that run's workspace
// (migration 0204), so a run id lifted from another workspace is a miss here
// and could not be stored anyway.
//
// A LINK IS AN ACCESS GRANT, NOT A COPY. The public read selects the run the
// link names and renders it as stored, cut down by projectReport() to what the
// report shows (seo-share-report.mjs, which also says what of Search Console
// may travel). Nothing is snapshotted: there is one report, and the room and
// the link read it from the same row.
//
// SO ONLY A FINAL REPORT IS SHARED. A crawl's stored score is not final until
// the facts job (seo-google-facts.mjs, every 15 minutes, for ASSESS_WITHIN_DAYS
// after a room crawl) has posted Google's facts and read the re-score back: a
// link minted before that would open one score today and another tomorrow, and
// disagree with a PDF already sent. `create` refuses until then, with the
// job's own predicate. It also refuses a list crawl (a few addresses are not a
// report of the site) and a crawl whose login failed (it read no page).
//
// A CLICK-WEIGHTED SCORE NEEDS THE OWNER'S YES. When the re-score weighed the
// pages by their Search Console clicks (`importance: 'crawl+gsc'`), `create`
// needs `includeClickWeightedScore: true` — the box on the share card — and
// records it on the row; the public read refuses a click-weighted score on a
// link made without it.
//
// ONE ANSWER FOR EVERY DEAD LINK. Unknown, revoked, expired, a crawl since
// deleted: the same 404 and the same body, so a stranger holding a token
// learns nothing about which it was. A token of the wrong shape is refused
// before any query.
//
// NEVER CACHED, NEVER INDEXED, NEVER REFERRED, NEVER FRAMED. `no-store` so a
// revoke takes effect on the next open rather than when a cache expires;
// `noindex` because a client report is not a page for search; `no-referrer`
// so the token never rides a Referer header off the page; `frame-ancestors
// 'none'` so no other site can put a client's report inside its own page.
//
// WHITE-LABEL, ON THE AGENCY'S OWN DOMAIN (SEO-1 story 31, migration 0209).
//
//   - THE BRAND travels with the report: the workspace's name, logo and two
//     colours from `seo_white_label`, as `brand` (null when none is set). It is
//     read live, not snapshotted, like the report itself.
//   - THE HOST decides whose links open. The public route passes `domain`: null
//     on one of our own hosts (report-host.mjs), where any live link opens, and
//     the host itself on an agency's, where only a link of the workspace that
//     owns that host opens. Another workspace's token on that host is the same
// [removed when published: a note that named a real site or a private business detail]
//   - EXPIRY is the owner's choice at create, from SHARE_EXPIRY_CHOICES.
//   - A PASSWORD is optional per link, stored hashed; a link that has one
//     answers 401 with the brand (so the page asking for it is the agency's)
//     until the right password arrives in a POST body. Wrong guesses are
//     rate-limited per link. seo-share-access.mjs says how.
//   - A VIEW is counted each time the report is handed over: `view_count` and
//     `last_viewed_at`, nothing about who. The room lists both per link.
//
// REPORT TEMPLATES (wave 3, unit D, migration 0228). `create` may name one of
// the workspace's templates; the link COPIES its sections (`sections`, null =
// the whole report) and projectReport() drops the others before the report
// leaves the server. The click-weighted consent is asked only when the score
// travels: without it, no figure a click weighting can reach is in the payload.

import { randomBytes } from 'node:crypto';
import { readJsonBody } from './seo-guards.mjs';
import { FACTS_PENDING_SQL, FACTS_SETTLE_DAYS, projectReport, reportSections } from './seo-share-report.mjs';
const SHARED_ORDER_SQL = `select enabled from public.runtime_flags where name = 'seo_shared_order'`;
import { ATTEMPT_SQL, VIEWED_SQL, WINDOW_MINUTES, hashPassword, passwordMatches, passwordProblem } from './seo-share-access.mjs';
import { brandOf } from './seo-white-label.mjs';
import { answerReportsMade } from './seo-reports-made.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

export { FACTS_SETTLE_DAYS };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const TOKEN_LENGTH = 24;

/** The column's CHECK (0204), applied before any query. */
export const SHARE_TOKEN_RE = /^[A-Za-z0-9]{24}$/;

/** How long a link works unless the owner chooses: a month — a client report
 *  is read in the weeks after the crawl, and S32's monthly email sends a fresh
 *  link with each month's report. */
export const SHARE_LINK_DAYS = 30;

/** What the owner may choose instead (story 31): a week to a year. The
 *  column's CHECK holds the year (migration 0209). */
export const SHARE_EXPIRY_CHOICES = Object.freeze([7, 30, 90, 365]);

/** Where a token opens, at the root of whichever host serves the app. */
export const sharePath = (token) => `/r/${token}`;

/** Twenty-four base62 characters, unbiased: a byte is used only below 248, the
 *  largest multiple of 62, so every character is equally likely (about 143
 *  bits). The same scheme as the Ask share token, twice the length: a report
 *  link lives for a month, not until somebody revokes one answer. */
export function mintShareToken() {
  let out = '';
  while (out.length < TOKEN_LENGTH) {
    for (const byte of randomBytes(TOKEN_LENGTH)) {
      if (byte >= 248) continue;
      out += ALPHABET[byte % 62];
      if (out.length === TOKEN_LENGTH) break;
    }
  }
  return out;
}

const iso = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(v).toISOString());

/** The live link a token names, on this host, and the workspace's brand — the
 *  link and its crawl joined on BOTH the run and the workspace. `$2` is the
 *  agency host the request came in on, or null on one of ours. Light: the
 *  crawl itself is read only once the link may be opened (RUN_SQL). */
const LINK_SQL = `
  select s.id, s.password_hash, s.includes_click_weighted_score, s.sections,
         r.summary ->> 'contract' as contract, r.summary #>> '{score,importance}' as importance,
         w.name, w.logo, w.primary_color, w.accent_color
    from seo_report_shares s
    join seo_audit_runs r on r.id = s.run_id and r.workspace_id = s.workspace_id
    left join seo_white_label w on w.workspace_id = s.workspace_id
   where s.token = $1 and s.revoked_at is null and s.expires_at > now() and r.status = 'done'
     and ($2::text is null or w.domain = $2::text)
   limit 1`;

/** The crawl, once the link may be opened — the link's liveness asked again,
 *  so a revoke that lands between the two reads still opens nothing. */
const RUN_SQL = `
  select r.summary, r.pages, r.finished_at
    from seo_report_shares s
    join seo_audit_runs r on r.id = s.run_id and r.workspace_id = s.workspace_id
   where s.id = $1 and s.revoked_at is null and s.expires_at > now() and r.status = 'done'`;

const NOT_FOUND = [404, { error: 'not_found' }];

/** Whether a link's sections carry the score card (null: the whole report). */
const carriesScore = (sections) => reportSections(sections).includes('score');

/**
 * What one token opens, as [status, body]:
 *   200 the report and the brand          401 a password is needed, or was wrong
 *   404 nothing (unknown, revoked,        429 too many wrong passwords this window
 *       expired, deleted, another
 *       workspace's link on this host)
 * opts: { domain (null on our hosts), password (a POST's guess, or undefined),
 *         count (false for a HEAD: a view is a report handed over) }.
 * @param {{ query: Function }} pool
 * @param {string} token
 * @param {{ domain?: string | null, password?: string, count?: boolean }} [opts]
 */
export async function openSharedReport(pool, token, { domain = null, password, count = true } = {}) {
  if (!SHARE_TOKEN_RE.test(String(token ?? ''))) return NOT_FOUND;
  const link = (await pool.query(LINK_SQL, [token, domain])).rows[0];
  if (!link || link.contract !== 'native-1') return NOT_FOUND;
  // A score weighted by Search Console clicks the owner did not include opens
  // nothing, rather than travelling without the owner's yes.
  const weighedClicks = (importance) => importance === 'crawl+gsc' && link.includes_click_weighted_score !== true
    && carriesScore(link.sections);
  if (weighedClicks(link.importance)) return NOT_FOUND;
  const brand = brandOf(link);
  if (link.password_hash) {
    if (typeof password !== 'string') return [401, { error: 'password_required', brand }];
    // Reserve the guess before comparing it (seo-share-access.mjs ATTEMPT_SQL).
    const reserved = (await pool.query(ATTEMPT_SQL, [link.id])).rows[0];
    if (!reserved) return [429, { error: 'too_many_attempts', retryAfterMinutes: WINDOW_MINUTES, brand }];
    if (!(await passwordMatches(password, reserved.password_hash))) return [401, { error: 'wrong_password', brand }];
  }
  const run = (await pool.query(RUN_SQL, [link.id])).rows[0];
  if (!run) return NOT_FOUND;
  // The facts job may have re-scored the crawl with Search Console clicks
  // between the two reads: the owner's yes is asked of the score that travels.
  if (weighedClicks(run.summary?.score?.importance)) return NOT_FOUND;
  const report = projectReport(run.summary, run.pages, iso(run.finished_at), link.sections);
  if (count) await pool.query(VIEWED_SQL, [link.id]);
  // CVL-461 S13: the shared report lists findings in the room's one fix-first order while seo_shared_order is on.
  const sharedOrder = await pool.query(SHARED_ORDER_SQL).then((r) => r.rows[0]?.enabled === true).catch(() => false);
  return [200, { ...report, brand, ...(sharedOrder ? { sharedOrder: true } : {}) }];
}

/** The report a token opens on one of our hosts with no password, or null.
 *  Counts no view: it is for a caller that reads, not a stranger that opens.
 * @param {{ query: Function }} pool
 * @param {string} token
 * @param {{ domain?: string | null }} [opts]
 */
export async function readSharedReport(pool, token, opts = {}) {
  const [status, body] = await openSharedReport(pool, token, { ...opts, count: false });
  return status === 200 ? body : null;
}

const PUBLIC_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
};

function send(res, status, body) {
  res.statusCode = status;
  for (const [name, value] of Object.entries(PUBLIC_HEADERS)) res.setHeader(name, value);
  if (status === 429) res.setHeader('retry-after', String(WINDOW_MINUTES * 60));
  res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
}

/** The public answer for one token, on a bare Node response.
 * @param {any} res
 * @param {{ pool: { query: Function }, token: string, domain?: string | null, password?: string, method?: string }} args
 */
export async function answerSharedReport(res, { pool, token, domain = null, password, method = 'GET' }) {
  if (!SHARE_TOKEN_RE.test(String(token ?? ''))) return send(res, 400, { error: 'not_a_report_link' });
  try {
    const [status, body] = await openSharedReport(pool, token, { domain, password, count: method !== 'HEAD' });
    return send(res, status, body);
  } catch (cause) {
    // Ours, not the reader's: the cause goes to the log, never into the body.
    console.error('[seo-share] lookup failed:', cause?.message ?? cause);
    return send(res, 503, { error: 'unavailable' });
  }
}

// ── the owner's side ──────────────────────────────────────────────────────

/** The workspace's live links, every one and for every crawl, each with the
 *  date its crawl finished: a link the room cannot list is a link the owner
 *  cannot revoke, and a link outlives the crawl that was newest when it was
 *  made. No cap: links are made one press at a time, and each one is a grant. */
const LIVE_SQL = `
  select s.id, s.token, s.run_id, s.created_at, s.expires_at, r.finished_at,
         s.password_hash is not null as password_protected, s.view_count, s.last_viewed_at,
         s.sections, t.name as template_name
    from seo_report_shares s
    join seo_audit_runs r on r.id = s.run_id and r.workspace_id = s.workspace_id
    left join seo_report_templates t on t.id = s.template_id and t.workspace_id = s.workspace_id
   where s.workspace_id = $1 and s.revoked_at is null and s.expires_at > now()
   order by s.created_at desc`;

/** What `create` needs to know about the crawl, in one read. `facts_pending`
 *  is the facts job's own selection (seo-share-report.mjs FACTS_PENDING_SQL,
 *  the same expression the room's audit read sends as `factsPending`). */
const CRAWL_SQL = `
  select status, source, summary ->> 'contract' as contract,
         summary #>> '{login,state}' as login_state,
         summary #>> '{score,importance}' as importance,
         ${FACTS_PENDING_SQL()} as facts_pending
    from seo_audit_runs where id = $1 and workspace_id = $2`;

const REFUSED = {
  missing: [404, { error: 'no_such_crawl', reason: 'That crawl is not in this workspace.' }],
  unfinished: [409, { error: 'not_shareable', reason: 'Only a finished crawl from our own crawler has a report to share.' }],
  list: [409, {
    error: 'not_shareable',
    reason: 'A list crawl reads only the addresses on its list, so it is not a report of the site. Share a crawl of the site.',
  }],
  login: [409, { error: 'not_shareable', reason: 'This crawl could not log in to the site, so it read no page and has no report to share.' }],
  template: [404, { error: 'no_such_template', reason: 'That report template is not in this workspace. Nothing was made.' }],
  pending: [409, {
    error: 'not_final',
    reason: 'This crawl’s score is not final yet: the facts Google holds about its pages are still being added, '
      + 'and they can change it. Share it once they are in.',
  }],
  consent: [409, {
    error: 'needs_consent',
    reason: 'This crawl’s score weighs each page partly by its Search Console clicks. Tick that the link may carry '
      + 'that score, then create it.',
  }],
};

const shareOf = (row) => ({
  id: row.id,
  runId: row.run_id,
  path: sharePath(row.token),
  createdAt: iso(row.created_at),
  expiresAt: iso(row.expires_at),
  // The date that says which report a link opens. Null on create, where the
  // card already knows: it is the crawl on screen.
  crawledAt: iso(row.finished_at),
  // Story 31: whether it asks for a password (never the password), and how
  // often it was opened and when last. A link just made was opened by nobody.
  passwordProtected: row.password_protected === true,
  views: Number(row.view_count ?? 0),
  lastViewedAt: iso(row.last_viewed_at),
  // Wave 3: the sections it carries (null: the whole report) and the template
  // it was made from, while that template exists.
  sections: Array.isArray(row.sections) ? row.sections : null,
  templateName: row.template_name ?? null,
});

/** CVL-388 S28 (owner grill Q26b): report links that open without signing in are switched off. */
export const SHARE_LINKS_OFF = true;
export const SWITCHED_OFF = 'Links that open without signing in are switched off. Anyone you want to read the report signs in to Convertlyft.';

/** deps: { pool, requireRole } — the server's own pool and role gate. */
export function createShareRoutes({ pool, requireRole }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  async function create(ws, body) {
    // CVL-388 S28: no link that opens without signing in is minted any more (owner grill Q26b).
    if (SHARE_LINKS_OFF) return [410, { error: 'switched_off', reason: SWITCHED_OFF }];
    const runId = body?.runId;
    if (!UUID_RE.test(String(runId ?? ''))) return [400, { error: 'bad_run' }];
    const crawl = (await pool.query(CRAWL_SQL, [runId, ws])).rows[0];
    if (!crawl) return REFUSED.missing;
    if (crawl.status !== 'done' || crawl.contract !== 'native-1') return REFUSED.unfinished;
    if (crawl.source === 'list') return REFUSED.list;
    if (crawl.login_state === 'failed') return REFUSED.login;
    if (crawl.facts_pending === true) return REFUSED.pending;
    // Wave 3: a template's sections, copied onto the link (null: the whole report).
    let template = null;
    if (body?.templateId !== undefined && body?.templateId !== null) {
      if (!UUID_RE.test(String(body.templateId))) return REFUSED.template;
      template = (await pool.query(
        'select id, name, sections from seo_report_templates where id = $1 and workspace_id = $2', [body.templateId, ws],
      )).rows[0];
      if (!template) return REFUSED.template;
    }
    const sections = template ? reportSections(template.sections) : null;
    const weighted = crawl.importance === 'crawl+gsc' && carriesScore(sections);
    if (weighted && body?.includeClickWeightedScore !== true) return REFUSED.consent;
    // Story 31: the owner's expiry, and an optional password, stored hashed.
    const days = body?.expiresInDays ?? SHARE_LINK_DAYS;
    if (!SHARE_EXPIRY_CHOICES.includes(days)) return [400, { error: 'bad_expiry', reason: 'Choose how long the link works: 7, 30, 90 or 365 days.' }];
    const wantsPassword = body?.password !== undefined && body?.password !== null && body?.password !== '';
    if (wantsPassword && passwordProblem(body.password)) return [400, { error: 'bad_password', reason: passwordProblem(body.password) }];
    const passwordHash = wantsPassword ? await hashPassword(body.password) : null;
    const made = await pool.query(
      `insert into seo_report_shares (token, workspace_id, run_id, expires_at, includes_click_weighted_score, password_hash,
                                      sections, template_id)
       select $1, r.workspace_id, r.id, now() + make_interval(days => $4), $5, $6, $7::text[], $8::uuid
         from seo_audit_runs r where r.id = $3 and r.workspace_id = $2
       returning id, token, run_id, created_at, expires_at, password_hash is not null as password_protected,
                 view_count, last_viewed_at, sections`,
      [mintShareToken(), ws, runId, days, weighted, passwordHash, sections, template?.id ?? null],
    );
    // The crawl was deleted between the two statements.
    if (!made.rows[0]) return REFUSED.missing;
    return [200, shareOf({ ...made.rows[0], template_name: template?.name ?? null })];
  }

  async function revoke(ws, id) {
    if (!UUID_RE.test(String(id ?? ''))) return [400, { error: 'bad_link' }];
    const { rows } = await pool.query(
      `update seo_report_shares set revoked_at = now()
        where id = $1 and workspace_id = $2 and revoked_at is null returning id`,
      [id, ws],
    );
    return rows[0] ? [200, { revoked: true }] : [404, { error: 'no_such_link' }];
  }

  return async function handleShares(req, res, ws) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    // Wave 5 (C): every link made, read by any seat, with its own gate (seo-reports-made.mjs).
    const query = new URL(req.url ?? '/', 'http://local').searchParams;
    if (req.method === 'GET' && query.has('made')) return answerReportsMade({ pool, requireRole }, req, res, ws, query.get('before'));
    // THE GATE FIRST, before the body is read: a refusal says nothing about
    // which crawls or links exist.
    // SEO room rebuild, story 61: any seat READS without a 403; only the owner
    // gets the links themselves (each path carries its secret token) and may write.
    const authz = await requireRole(req, ws, req.method === 'GET' ? 'member' : 'owner');
    if (!authz.ok) return json(res, authz.status, { error: authz.error });
    if (req.method === 'GET') {
      if (authz.role !== 'owner') return json(res, 200, { shares: [], canManage: false });
      const { rows } = await pool.query(LIVE_SQL, [ws]);
      return json(res, 200, { shares: rows.map(shareOf), canManage: true });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { error: 'bad_body' });
    }
    const [status, answer] = body?.action === 'create'
      ? await create(ws, body)
      : body?.action === 'revoke'
        ? await revoke(ws, body.id)
        : [400, { error: 'unknown_action' }];
    return json(res, status, answer);
  };
}
