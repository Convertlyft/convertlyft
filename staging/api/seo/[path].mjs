import { assertSameOrigin, requireSession, workspaceDoor } from '../_lib/require-session.mjs';
import { refuseWhileViewAs } from '../_lib/view-as.mjs';
import { recordScreenRead } from '../_lib/gate.mjs';
import { json, privateReply } from '../_lib/respond.mjs';
import { DEFAULT_WORKSPACE, UUID_RE, poolerConnectionString } from '../_lib/db.mjs';
import { SUPABASE_SSL } from '../_lib/supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)
import { isFlagOn } from '../_lib/flags.mjs'; // CVL-444 S2: the runtime flags the SEO server reads

/**
 * Gated wrapper for apps/web/seo-server.mjs (createSeoServer). GET reads pass
 * the session + per-workspace door (`ws` rides the query string there, so
 * `workspaceAllowed` really does run). POST /seo/action is the paid/setup
 * surface: session + same-origin here, and the membership/role refusal in the
 * delegate itself, where the body-borne `ws` is parsed (`apps/web/seo-authz.mjs`
 * demands the owner row; it never honoured OWNER_EMAIL).
 *
 * NO CREDENTIAL IS INJECTED. This wrapper used to add `X-Owner-Token` from the
 * env for OWNER_EMAIL; that shared secret is deleted (`docs/DESIGN.md` §7.2).
 */

/** Test seam: replace the delegate ({ (req, res) }) — pass null to restore. */
let delegateOverride = null;
export function setSeoDelegateForTesting(fn) {
  delegateOverride = fn;
}

let seoServer = null;
async function delegate(req, res) {
  if (delegateOverride) return delegateOverride(req, res);
  if (!seoServer) {
    const [{ createSeoServer, resolveEnv }, pgModule] = await Promise.all([
      import('../../vendor/web/seo-server.mjs'),
      import('pg'),
    ]);
    const env = resolveEnv();
    const password = env.CONVERTLYFT_DB_PASSWORD;
    if (!password) throw new Error('CONVERTLYFT_DB_PASSWORD not configured');
    const pool = new pgModule.default.Pool({
      // Transaction pooler (:6543) — the serverless shape, max 1 connection.
      connectionString: poolerConnectionString(password, 6543),
      ssl: SUPABASE_SSL,
      connectionTimeoutMillis: 10_000,
      max: 1,
    });
    // Unheard, an idle client's dropped connection kills the instance (CVL-221; scale review 2026-10-06).
    pool.on('error', (error) => console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error));
    seoServer = createSeoServer({
      pool,
      env,
      dfsBaseUrl: env.DATAFORSEO_BASE_URL,
      defaultWorkspace: DEFAULT_WORKSPACE,
      isFlagOn,
    });
  }
  await new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    seoServer.emit('request', req, res);
  });
}

/** The delegate's own path: it serves /seo/* verbatim, so restore that shape
 *  when the router hands us the /api/seo destination form. */
function upstreamUrl(url) {
  let path = url.pathname;
  if (path === '/api/seo' || path === '/api/seo/') path = '/seo';
  else if (path.startsWith('/api/seo/')) path = `/seo${path.slice('/api/seo'.length)}`;
  return path + url.search;
}

/**
 * THE SIX SPEC-DECLARED MIRRORS THIS WRAPPER SHADOWS. `packages/tools`
 * publishes `/api/seo/rank` as the REST address of `cvl_seo_rank`, and so on;
 * this wrapper owns the path and is session-only, so a token answered 401
 * there (measured on production, 2026-09-02). A bearer caller is sent to the
 * one REST door for catalogue reads, `GET /api/tools/<name>`
 * (`.archive/web/lib/tool-route.ts`), with the query intact; a cookie caller
 * keeps the dashboard's own shape. Pinned against the specs in
 * `.archive/web/tests/442-tool-route.test.ts`.
 */
const BEARER_MIRRORS = {
  '/seo/rank': 'cvl_seo_rank',
  '/seo/keywords': 'cvl_seo_keywords',
  '/seo/competitors': 'cvl_seo_competitors',
  '/seo/backlinks': 'cvl_seo_backlinks',
  '/seo/audit': 'cvl_seo_audit',
  '/seo/ai': 'cvl_seo_ai',
  // SEO room rebuild (2026-10-07): the room's reads, same door.
  '/seo/flow': 'cvl_seo_flow',
  '/seo/keyword': 'cvl_seo_keyword',
  '/seo/opportunities': 'cvl_seo_opportunities',
  '/seo/brief': 'cvl_seo_brief',
  '/seo/agency-matrix': 'cvl_seo_agency_matrix',
  // CVL-388 QA-009: spec-declared and listed in llms-full, but a token got 401 here (prod 2026-10-18).
  '/seo/sitemaps': 'cvl_seo_sitemaps',
};

/** The room's FREE writes for a bearer (opt-in seo:write): 307 keeps POST and its body. */
const BEARER_WRITES = {
  '/seo/track-keywords': 'cvl_seo_track_keywords',
  '/seo/untrack-keywords': 'cvl_seo_untrack_keywords',
  '/seo/set-competitor-state': 'cvl_seo_set_competitor_state',
  '/seo/opportunity-track': 'cvl_seo_opportunity_track',
  '/seo/set-keyword-money': 'cvl_seo_set_keyword_money',
  '/seo/map-keyword-page': 'cvl_seo_map_keyword_page',
  '/seo/add-keywords': 'cvl_seo_add_keywords',
  '/seo/add-market': 'cvl_seo_add_market',
  // CVL-388 QA-009: the same gap on the writes (prod 2026-10-18: 401 for a token).
  '/seo/brief-keywords': 'cvl_seo_brief_keywords',
  '/seo/submit-sitemap': 'cvl_seo_submit_sitemap',
};

export default async function handler(req, res) {
  privateReply(res); // C23: never a shared cache, refusals included
  // Admin A7 (decisions §4): THE shared view-as guard, before anything else —
  // while a view-as grant cookie is present, nothing but a read gets through.
  const viewAsRefusal = refuseWhileViewAs(req);
  if (viewAsRefusal) return json(res, viewAsRefusal.status, { error: viewAsRefusal.error });
  const started = Date.now();
  const url = new URL(req.url ?? '/', 'http://localhost');
  const target = upstreamUrl(url);
  const method = req.method ?? 'GET';

  // CVL-1062: cvl_seo_issue_on_purpose was removed on its sunset day, and this, its announced REST mirror, with it.
  // Answered before any credential is read, so a token and no token are told the same thing the tool route says.
  if (method === 'POST' && target.split('?')[0] === '/seo/issue-on-purpose') {
    return json(res, 404, { error: 'no tool named cvl_seo_issue_on_purpose', code: 'no_such_tool' });
  }

  if (method === 'GET' && /^bearer\s+\S+/i.test(req.headers.authorization ?? '')) {
    const tool = BEARER_MIRRORS[target.split('?')[0]];
    if (tool) {
      // The platform puts this file's own `[path]` segment into the query
      // (`?path=rank`, measured on production); it is the route's, not the
      // caller's, and does not travel.
      const query = new URLSearchParams(url.search);
      query.delete('path');
      const qs = query.toString();
      res.statusCode = 307;
      res.setHeader('location', `/api/tools/${tool}${qs ? `?${qs}` : ''}`);
      res.end();
      return;
    }
  }

  if (method === 'POST' && /^bearer\s+\S+/i.test(req.headers.authorization ?? '')) {
    const tool = BEARER_WRITES[target.split('?')[0]];
    if (tool) {
      res.statusCode = 307;
      res.setHeader('location', `/api/tools/${tool}`);
      res.end();
      return;
    }
  }

  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });

  if (method === 'POST' && target.split('?')[0] === '/seo/action') {
    // Paid/setup writes. THE MEMBERSHIP CHECK IS NOT HERE — it is in the
    // delegate (`apps/web/seo-authz.mjs`), because `ws` rides the JSON body,
    // which this wrapper does not consume and structurally cannot: a wrapper
    // that read the stream could not then hand it to the delegate. That is why
    // this branch never had one, and why the `X-Owner-Token` it used to inject
    // was the whole of the service's authorization. The secret is deleted
    // (`docs/DESIGN.md` §7.2); the delegate now resolves
    // `(user, workspace) -> role` from the same `__Host-cvl_account` cookie this
    // request already carries and refuses 401/403 itself.
    //
    // THE OUTER DOOR IS GONE (2026-09-02, owner: "drive it yourself"). It
    // used to be `isOwnerEmail(identity.email)` — strictly more restrictive
    // than the model, refusing a legitimate workspace owner who is not
    // OWNER_EMAIL, and kept only because deleting it was blocked on the
    // [removed when published: a note that named a real site or a private business detail]
    // [removed when published: a note that named a real site or a private business detail]
    // [removed when published: a note that named a real site or a private business detail]
    // `(user, workspace) -> role` check — which never honoured OWNER_EMAIL and
    // always demanded the owner row — is now the whole gate, and it refuses
    // exactly what this line refused for anyone who could pass it. What
    // changes: the dogfood workspace's own owner can press "Crawl the site".
    // `workspaceAllowed`'s OWNER_EMAIL grant on READS is gone too (admin Q-A, 2026-10-11).
    const denied = assertSameOrigin(req);
    if (denied) return json(res, denied.status, { error: denied.error });
  } else {
    const ws = url.searchParams.get('ws') ?? DEFAULT_WORKSPACE;
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    const doorRefusal = await workspaceDoor(req, identity, ws);
    if (doorRefusal) return json(res, doorRefusal.status, { error: doorRefusal.error });
    if (method !== 'GET') {
      const denied = assertSameOrigin(req);
      if (denied) return json(res, denied.status, { error: denied.error });
    }
  }

  // Same as the stats wrapper: which screen, beside the read, never before it.
  const opened =
    method === 'GET' && !identity.viewAs
      ? recordScreenRead({
          userId: identity.userId,
          workspaceId: url.searchParams.get('ws') ?? DEFAULT_WORKSPACE,
          operation: `GET ${target.split('?')[0]}`,
          durationMs: Date.now() - started,
        })
      : null;
  req.url = target;
  const out = await delegate(req, res);
  await opened;
  return out;
}
