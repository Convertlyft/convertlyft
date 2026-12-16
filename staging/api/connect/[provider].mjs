import { assertSameOrigin, requireSession, workspaceDoor } from '../_lib/require-session.mjs';
import { renewSession } from '../_lib/session-renew.mjs';
import { refuseWhileViewAs } from '../_lib/view-as.mjs';
import { json, privateReply } from '../_lib/respond.mjs';
import { UUID_RE } from '../_lib/db.mjs';
import { SUPABASE_SSL } from '../_lib/supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)

/**
 * Gated wrapper for apps/connect-server/server.ts (createConnectServer).
 *
 * Route rules on staging:
 *  - /connect/local-token         -> 404 ALWAYS (loopback-only convenience;
 *                                    never delegated, never confirmed).
 *  - POST /connect/github/webhook -> delegated WITHOUT a session — GitHub's
 *                                    HMAC over the raw body is the gate.
 *  - GET /connect/github/callback -> delegated WITHOUT a session CHECK HERE, but
 *                                    with the request's cookies intact: it is
 *                                    the person's own browser back from
 *                                    github.com, and the delegate requires the
 *                                    __Host-cvl_account session of the account the
 *                                    signed state names. Not refused here so a
 *                                    signed-out return still gets the
 *                                    delegate's friendly redirect
 *                                    (reason=signed_out), not a bare 401.
 *  - POST /connect/ask/guide      -> delegated WITHOUT a session, same-origin
 *                                    checked HERE first; the delegate holds
 *                                    the per-IP quota and the on/off switch.
 *                                    GET falls through to the door (401).
 *  - GET /connect/errors/brief    -> delegated WITHOUT a session — the
 *                                    signed, expiring link is the gate.
 *  - GET /connect/swaps/preview   -> delegated WITHOUT a session — the
 *                                    signed, 2-hour, one-swap token is the gate.
 *  - /auth/*                      -> 404: the S7 functions own auth.
 *  - everything else              -> session + workspace door (ws param when
 *                                    present) + same-origin on non-GET. NO
 *                                    credential is injected: the delegate does
 *                                    its own (user, workspace) -> role refusal
 *                                    on every route, from the same cookie.
 */

/** Test seam: replace the delegate ({ (req, res) }) and the settle wait — pass null to restore. */
let delegateOverride = null;
let settlesOverride = null;
export function setConnectDelegateForTesting(fn, settles = null) {
  delegateOverride = fn;
  settlesOverride = settles;
}

let connectServer = null;
let settlesWritten = null;
async function delegate(req, res) {
  if (delegateOverride) {
    const out = await delegateOverride(req, res);
    await settlesOverride?.();
    return out;
  }
  if (!connectServer) {
    const [{ createConnectServer, settlesWritten: written }, { resolveEnv, dashboardDatabaseUrl }, { pgStore }, pgModule] = await Promise.all([
      import('../../vendor/connect/server.mjs'),
      import('../../vendor/connect/lib/config.mjs'),
      import('../../vendor/connect/lib/connections-store.mjs'),
      import('pg'),
    ]);
    const env = resolveEnv();
    // DASHBOARD_DATABASE_URL (the cvl_dashboard role, 8 s statement limit) when
    // set; otherwise the postgres pooler user, exactly as before.
    const connectionString = dashboardDatabaseUrl(env, '6543');
    if (!connectionString) throw new Error('CONVERTLYFT_DB_PASSWORD not configured');
    const pool = new pgModule.default.Pool({
      // Transaction pooler (:6543) — the serverless shape, max 1 connection.
      connectionString,
      ssl: SUPABASE_SSL,
      connectionTimeoutMillis: 10_000,
      max: 1,
    });
    // Unheard, an idle client's dropped connection kills the instance (CVL-221; scale review 2026-10-06).
    pool.on('error', (error) => console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error));
    connectServer = createConnectServer({ env, store: pgStore(pool) });
    settlesWritten = written;
  }
  await new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    connectServer.emit('request', req, res);
  });
  // CVL-647: Vercel freezes this function once it returns (no waitUntil), and a narration cut off mid-stream writes
  // its vendor_calls row after the reply (its cost settle). Wait for that row, bounded by settlesWritten's own cap.
  await settlesWritten();
}

/** The delegate serves /connect/* verbatim; restore that shape when the
 *  router hands us the /api/connect destination form. */
function upstreamUrl(url) {
  let path = url.pathname;
  if (path === '/api/connect' || path === '/api/connect/') path = '/connect';
  else if (path.startsWith('/api/connect/')) path = `/connect${path.slice('/api/connect'.length)}`;
  return path + url.search;
}

export default async function handler(req, res) {
  privateReply(res); // C23: never a shared cache, refusals included
  // Admin A7 (decisions §4): THE shared view-as guard, before anything else —
  // while a view-as grant cookie is present, nothing but a read gets through.
  const viewAsRefusal = refuseWhileViewAs(req);
  if (viewAsRefusal) return json(res, viewAsRefusal.status, { error: viewAsRefusal.error });
  const url = new URL(req.url ?? '/', 'http://localhost');
  const target = upstreamUrl(url);
  const path = target.split('?')[0];
  const method = req.method ?? 'GET';

  // CVL-990 F1: the delegate is served /connect/* and nothing else. `url` is normalised (WHATWG resolves `..` and
  // `%2e%2e`), so a path that climbs out of the mount, /connect/%2e%2e/api/tokens, is /api/tokens here: upstreamUrl
  // passes it through, and the connect-server would answer it with its own routes (its token mint among them).
  if (path !== '/connect' && !path.startsWith('/connect/')) return json(res, 404, { error: 'not_found' });
  // NEVER on staging: the token hand-off exists for the loopback preview only.
  if (path === '/connect/local-token') return json(res, 404, { error: 'not_found' });
  // The S7 auth functions own /auth/*; this wrapper never serves it.
  if (path === '/auth' || path.startsWith('/auth/')) return json(res, 404, { error: 'not_found' });

  if (path === '/connect/github/webhook' && method === 'POST') {
    req.url = target;
    return delegate(req, res); // HMAC-gated inside the delegate
  }
  if (path === '/connect/github/callback' && method === 'GET') {
    req.url = target;
    // Session + same-account + signed-state gated INSIDE the delegate, which
    // reads the __Host-cvl_account cookie this request carries. CVL-618: renewed
    // first, so an hour spent on github.com does not come back "signed out".
    await renewSession(req, res);
    return delegate(req, res);
  }
  /*
   * POST /connect/billing/stripe/webhook — ungated here, HMAC-gated inside.
   *
   * ADDED 2026-08-29 WITH THE DEPTH-3 SHIM, and it is that shim's direct
   * consequence. Three-segment `/connect/**` used to 404 at the platform, so
   * this route was unreachable and the session gate below never saw it. Now it
   * is reachable — and a session gate in front of a WEBHOOK is worse than the
   * 404 was: Stripe authenticates with a signature, holds no cookie, and would
   * retry a 401 on a schedule while credits silently never posted. That is the
   * exact failure `billing-routes.ts` argues about — "a payment that cannot come
   * back is not a payment".
   *
   * IT IS SAFE TO DELEGATE UNGATED because the delegate is the gate:
   * `stripe-webhook.ts` verifies the signature with a timing-safe compare
   * against `CVL_STRIPE_WEBHOOK_SECRET`, refuses every delivery when that secret
   * is absent, and answers `401 bad_signature` otherwise. Same shape as GitHub's
   * two above.
   *
   * `/connect/destinations/slack/callback` is NOT here on purpose. It is named as
   * a redirect target by `destination-slack.ts` and no route in the
   * connect-server serves it, so exempting it would open a door onto nothing.
   * It stays gated until that handler exists.
   */
  /*
   * POST /connect/telegram/webhook — Telegram holds no cookie either; it sends
   * the secret_token we set, and telegram-bot.ts refuses any delivery without
   * it (401). Gated here, every message to the bot was a 401 (audit 2026-10-10).
   */
  if (path === '/connect/telegram/webhook' && method === 'POST') {
    req.url = target;
    return delegate(req, res);
  }
  if (path === '/connect/billing/stripe/webhook' && method === 'POST') {
    req.url = target;
    return delegate(req, res);
  }
  /*
   * GET /connect/billing/refill — the daily credit refill, called by Vercel's
   * scheduler (`crons` in vercel.json) with `Authorization: Bearer $CRON_SECRET`.
   * A machine with no session, like the webhook; `stripe-routes.ts` checks the
   * bearer with a timing-safe compare and answers 401 without it.
   */
  if (path === '/connect/billing/refill' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }
  /*
   * GET /connect/billing/sweep — the billing sweep (pricing spec step 5: dunning
   * past the grace; auto top-up was removed, CVL-388 S30), called by the same scheduler
   * every five minutes with the same bearer. The delegate checks it exactly as
   * the refill's does and answers 401 without it; the session door would answer
   * 401 to the scheduler, which is what kept this cron from running.
   */
  if (path === '/connect/billing/sweep' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }
  /*
   * POST /connect/ask/guide — the anonymous guide lane (DESIGN v2 D11).
   *
   * A visitor on the marketing site has no account, so the session door
   * cannot stand in front of this one route. What stands there instead is
   * SAME-ORIGIN, checked before the delegate is even imported: the lane ends
   * in a model call with a per-IP quota, and a page on another origin must
   * not be able to spend that quota through a visitor's browser. The delegate
   * (`lib/ask-guide.ts`) holds the quota, the question bound and the
   * `CVL_GUIDE_ENABLED` switch — nothing is stored and no workspace is read.
   *
   * POST ONLY. A GET falls through to `requireSession` and answers 401, which
   * is what `scripts/verify-deploy.mjs`'s derived `/connect/**` GET probe
   * expects of every route the dashboard calls.
   */
  if (path === '/connect/ask/guide' && method === 'POST') {
    const denied = assertSameOrigin(req);
    if (denied) return json(res, denied.status, { error: denied.error });
    req.url = target;
    return delegate(req, res);
  }

  /*
   * GET /connect/team/invite — the accept card (TEAM-INVITES S4, Q32).
   *
   * Read BEFORE the person has an account or a session, so the session door
   * cannot stand in front of it. The link's token is the credential: the
   * delegate answers one 404 for a cancelled, accepted or never-issued link,
   * and what it shows for a live one is what the invite email already told its
   * holder. GET ONLY — `POST /connect/team/accept` falls through to the door.
   */
  if (path === '/connect/team/invite' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }

  /*
   * GET /connect/brief-access/invite — a writer's accept card (CVL-388 S28-b), read before sign-in, exactly as the
   * team card above: the token is the credential and the delegate answers one 404 for any dead link (and 404 to
   * everything while CVL_WRITER_INVITES is off). GET ONLY: the accept and the brief itself fall through to the door.
   */
  if (path === '/connect/brief-access/invite' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }

  /*
   * GET /connect/errors/brief — once the full fix brief behind a signed link
   * (Errors room Task 15, spec §11 door 4). CVL-388 S28: it now answers 410 to
   * everyone (no link opens without signing in); the exemption stays so the
   * caller hears that, not a bare 401 from the session door.
   *
   * A developer deep link opens Claude Code, Cursor or Codex with the short
   * prompt and this link; the tool that reads it holds no Convertlyft session,
   * so the session door cannot stand in front of it. The link is the credential:
   * the delegate (`lib/error-brief-routes.ts`) checks its HMAC and its 7-day
   * expiry and answers 401 for a bad or missing one — a signature check this
   * wrapper does not repeat, the same way it leaves the webhooks' HMACs to the
   * delegate. GET ONLY and this ONE path: `/connect/errors/brief-link` (the
   * mint) and `/connect/errors/issue` (the room's read) fall through to the door.
   */
  if (path === '/connect/errors/brief' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }

  /*
   * GET /connect/swaps/preview — one switched-off swap, for whoever holds its
   * link (Swaps redesign, app audit 2026-09-30; §6.6).
   *
   * [removed when published: a note that named a real site or a private business detail]
   * ?cvl_preview=<token> (packages/tracker/src/boot.ts) — a browser with no
   * Convertlyft session, which could not send one cross-site anyway, so the
   * session door answered 401 to every preview. The token is the credential:
   * the delegate (`lib/swap-routes.ts`) checks its HMAC and expiry and answers
   * one swap, never a list. GET ONLY and this ONE path.
   */
  if (path === '/connect/swaps/preview' && method === 'GET') {
    req.url = target;
    return delegate(req, res);
  }

  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });

  const ws = url.searchParams.get('ws');
  if (ws !== null) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    const doorRefusal = await workspaceDoor(req, identity, ws);
    if (doorRefusal) return json(res, doorRefusal.status, { error: doorRefusal.error });
  }
  if (method !== 'GET') {
    const denied = assertSameOrigin(req);
    if (denied) return json(res, denied.status, { error: denied.error });
  }

  // NO CREDENTIAL IS INJECTED, and this is the line that used to make
  // Convertlyft single-owner: it dropped any inbound `X-Owner-Token` and re-added
  // the env's copy ONLY when `isOwnerEmail(identity.email)`, so a signed-in
  // customer reached every write route and read a 401 from the delegate. The
  // shared secret is deleted (`docs/DESIGN.md` §7.2) and the delegate now
  // resolves `(user, workspace) -> role` from the `__Host-cvl_account` cookie this
  // request already carries — every mutating route in `apps/connect-server`
  // calls `requireRole` (commit 1988cd26), so there is nothing left to arm.
  //
  // `workspaceAllowed` above no longer consults `isOwnerEmail` (admin Q-A,
  // 2026-10-11): membership is the only door.

  req.url = target;
  return delegate(req, res);
}
