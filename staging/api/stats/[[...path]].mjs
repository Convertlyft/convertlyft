import { assertSameOrigin, requireSession, workspaceDoor } from '../_lib/require-session.mjs';
import { refuseWhileViewAs } from '../_lib/view-as.mjs';
import { recordScreenRead } from '../_lib/gate.mjs';
import { json, privateReply } from '../_lib/respond.mjs';
import { DEFAULT_WORKSPACE, UUID_RE } from '../_lib/db.mjs';

// CVL-968 (a): this function's database waits count as '/api/stats' (pool-wait.mjs), from the route file, never the URL.
globalThis.__cvlPoolKind = '/api/stats';

/**
 * Gated wrapper for apps/web/server.mjs (the read-only stats service).
 * vercel.json rewrites the 21 data paths (/live /summary ... /workspaces)
 * to /api/stats/:path; EVERY request here passes the __Host-cvl_account session
 * before the delegate touches the database, and every request but the tenant
 * roster also passes the per-workspace door.
 *
 * /workspaces is the one exemption, and it is the bootstrap circle: it is the
 * call a client makes to find out WHICH workspaces it has, so it cannot carry
 * a ?ws. Resolving one anyway (DEFAULT_WORKSPACE) and checking membership of
 * THAT refused the answer to everyone who is not a member of the default — a
 * [removed when published: a note that named a real site or a private business detail]
 * The session is still required (anon is 401, not an empty 200); the delegate
 * filters the roster to the identity this wrapper passes it.
 */

/** Test seam: replace the delegate ({ (req, res) }) — pass null to restore. */
let delegateOverride = null;
export function setStatsDelegateForTesting(fn) {
  delegateOverride = fn;
}

let realHandler = null;
async function delegate(req, res) {
  if (delegateOverride) return delegateOverride(req, res);
  if (!realHandler) {
    // Serverless shape: the transaction pooler (:6543), set BEFORE the module
    // builds its pool. ||= keeps an explicit project-env override in charge.
    process.env.CONVERTLYFT_DB_POOLER_PORT ||= '6543';
    const web = await import('../../vendor/web/server.mjs');
    // CVL-388 CVA-8: no read left running after the answer — the function is frozen once it is sent.
    web.setRefreshBehind(false);
    // 0258: a failed stats query reaches platform_errors and Sentry, not only the log.
    web.setErrorReporter(async (error, context) => {
      const { captureAndSend } = await import('../../vendor/db/server-errors.mjs');
      await captureAndSend('web', error, context);
    });
    // CVL-388 QA-054: a read refused for time is a warning signal (never an error), throttled per room x site.
    web.setSignalReporter((signal, context) => {
      void import('../../vendor/db/server-errors.mjs')
        .then(({ captureSignalThrottled }) => captureSignalThrottled('web', signal, context, { warning: true }))
        .catch(() => { /* the reporter must never be the second outage */ });
    });
    // CVL-582 S4: /replay reads rec1 recordings through the same store /api/replay/rec writes them with.
    const { replayStoreFromEnv } = await import('../../vendor/db/replay-store.mjs');
    // CVL-582 S18: recordings are answered as signed links once `replay_signed_urls` (every site) or
    // `replay_signed_ws_<site id without dashes>` (one site: ours first, then the comparison set) is on.
    const { isFlagOn } = await import('../_lib/flags.mjs');
    const signedFor = async (ws, db) => (await isFlagOn(db, 'replay_signed_urls')) || isFlagOn(db, `replay_signed_ws_${ws.replaceAll('-', '')}`);
    web.setRecStore(replayStoreFromEnv(process.env, { timeoutMs: 30_000 }), { signedFor });
    // CVL-582 S17c: /session reads a visit's events from the cold archive once its month is dropped (S17b).
    const { readEvents } = await import('../../vendor/db/events-read.mjs');
    const archive = replayStoreFromEnv(process.env, { timeoutMs: 30_000 });
    web.setEventsArchive(archive && (async (db, ws, session, from, to) => {
      const rows = [];
      for await (const r of readEvents(db, archive, ws, from, to, { subject: [session] })) rows.push(r);
      return rows;
    }));
    realHandler = web.handleRequest;
  }
  return realHandler(req, res);
}

/** The delegate's own path: strip the /api/stats mount when the router hands
 *  us the destination form; the rewrite's source form passes through. */
function upstreamPath(url) {
  let path = url.pathname;
  if (path === '/api/stats' || path === '/api/stats/') path = '/';
  else if (path.startsWith('/api/stats/')) path = path.slice('/api/stats'.length);
  return path;
}

/** The two headers this wrapper — and ONLY this wrapper — may set. The
 *  delegate reads the caller's identity off them (see the header block in
 *  apps/web/server.mjs), so an inbound copy is a forgery attempt and is
 *  deleted on every path before either is written. */
const IDENTITY_HEADERS = ['x-cvl-user-id', 'x-cvl-owner', 'x-cvl-view-ws'];

/** The routes whose payload contains the TENANT ROSTER, and so the only two
 *  the identity is handed to: /workspaces is the roster, and /summary embeds
 *  the same list. Every other route is workspace-scoped data the ws door
 *  already covers, and is given no identity at all — least privilege, and it
 *  keeps the strip above load-bearing for the other nineteen paths. */
const ROSTER_PATHS = new Set(['/workspaces', '/summary']);
/** E7: reads that answer per person — /replay marks the recording watched by this person and
 *  /replays shows what this person has not watched. They need to be told who is asking. */
const PERSON_PATHS = new Set(['/replays', '/replay']);

/** Reads that are not a screen someone opened: the sidebar's Errors badge is fetched beside EVERY
 *  screen, so recording it would count a screen read per visit to anything (Errors room, final review
 *  item 11) — and the invited-users experiment is measured by these rows. "Show 25 more" in the Errors
 *  room (/errors-rows) is a page of a screen already counted as GET /errors, not a screen of its own. The
 *  Page types badge (PT8) is the same kind of poll as the Errors one. Paths' page types (PT11,
 *  /page-types-report) is read beside /page-flow, which already counts the Paths screen. The top products
 *  list (PT12, /top-products) is read beside /page-types?type=, which already counts the Page types screen. CVL-523's
 *  /visit-rule-note is read beside Home's chart and Traffic's tiles, which count their own screens. CVL-889's /overview
 *  is read beside Home's /summary, which counts the Home screen. CVL-921 S11's /bots is read beside Home's /summary and
 *  Traffic's /analytics. CVL-921 S12's /recorded-share is read beside /replays, which counts the Recordings screen. */
const NOT_A_SCREEN = new Set(['/errors-badge', '/errors-rows', '/page-types-badge', '/page-types-report', '/top-products', '/visit-rule-note', '/overview', '/bots', '/recorded-share']);

export default async function handler(req, res) {
  privateReply(res); // C23: never a shared cache, refusals included
  // Admin A7 (decisions §4): THE shared view-as guard, before anything else —
  // while a view-as grant cookie is present, nothing but a read gets through.
  const viewAsRefusal = refuseWhileViewAs(req);
  if (viewAsRefusal) return json(res, viewAsRefusal.status, { error: viewAsRefusal.error });
  const started = Date.now();
  // Strip first, on EVERY path — public read included — so this deletion is the
  // only door the headers can come through. The delegate is imported
  // in-process (see delegate() above), never reachable around this function.
  for (const name of IDENTITY_HEADERS) delete req.headers[name];

  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = upstreamPath(url);

  // Every path needs a session. The demo workspace that used to be published
  // to anonymous reads was removed on 2026-09-29, and its door with it.
  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });

  if (ROSTER_PATHS.has(path) || PERSON_PATHS.has(path)) {
    // The delegate filters the embedded roster on the caller's id. x-cvl-owner
    // is never set any more (admin decisions §2, Q-A: no owner read-all), and
    // stays in IDENTITY_HEADERS so an inbound copy is still stripped.
    // Admin A7: a view-as reader's roster is the one granted workspace, never the
    // admin's own seats (apps/web/server.mjs callerFrom).
    if (identity.viewAs) req.headers['x-cvl-view-ws'] = identity.viewAs.workspaceId;
    else req.headers['x-cvl-user-id'] = identity.userId ?? '';
  }

  // The per-workspace door. /workspaces — and ONLY /workspaces — is exempt,
  // because it is the bootstrap circle (see the module docblock). /summary is
  // NOT exempt: it names a ws and still needs membership of it. Only the list
  // it embeds narrowed.
  if (path !== '/workspaces') {
    const ws = url.searchParams.get('ws') ?? DEFAULT_WORKSPACE;
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    const doorRefusal = await workspaceDoor(req, identity, ws);
    if (doorRefusal) return json(res, doorRefusal.status, { error: doorRefusal.error });
    // Pin the checked ws on the forwarded URL. Without it the delegate resolves its OWN default
    // [removed when published: a note that named a real site or a private business detail]
    url.searchParams.set('ws', ws);
  }

  if ((req.method ?? 'GET') !== 'GET') {
    const denied = assertSameOrigin(req);
    if (denied) return json(res, denied.status, { error: denied.error });
  }

  // Started beside the delegate, not before it: the row must not add a
  // database round trip to the read it describes.
  // A view-as read is not the customer opening a screen; its grant row is its audit.
  const opened =
    (req.method ?? 'GET') === 'GET' && !NOT_A_SCREEN.has(path) && !identity.viewAs
      ? recordScreenRead({
          userId: identity.userId,
          workspaceId: path === '/workspaces' ? null : (url.searchParams.get('ws') ?? DEFAULT_WORKSPACE),
          operation: `GET ${path}`,
          durationMs: Date.now() - started,
        })
      : null;
  req.url = path + url.search;
  const out = await delegate(req, res);
  await opened;
  return out;
}
