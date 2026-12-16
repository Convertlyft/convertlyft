/**
 * convertlyft connect-server — the write-capable half of the preview stack.
 *
 * A port of the OLD app's native GitHub connector (.archive/web/lib/connect-*,
 * deploy-push, repo-scan) onto a small plain-Node service, in the style of
 * apps/web/server.mjs: manual routing, input validation at the boundary, no
 * framework, no deps beyond pg. Binds 127.0.0.1 only. LOCAL-FIRST owner tool:
 * it talks to the PROD Supabase database and to GitHub, and nothing else.
 *
 * AUTH. `lib/authz.ts` resolves `(user, workspace) -> role` from the
 * `__Host-cvl_account` cookie and `workspace_members`, semantically identical to
 * `.archive/web/lib/auth.ts:68`, and refuses 401 unauthenticated / 403
 * non-member / 403 member-on-a-write. Writes require `owner`; reads require
 * `member`; Ask is `owner` throughout, because DESIGN.md §7.2 puts Ask and
 * billing on the owner side and `/ask/list` carries the spend ledger. EVERY
 * mutating route calls it — there is no service-wide gate to stand behind, and
 * a new route that forgets the check is open, which is what the per-family
 * `*-authz.test.ts` suites exist to catch.
 *
 * The families, and where each one's check lives: board and insights
 * (`board-routes.ts`) · ask (`ask-routes.ts`, and `ask-turn.ts` for the turn,
 * BEFORE any spend) · funnels and operator/schedule (`funnel-routes.ts`) ·
 * alerts (`alert-routes.ts`) · heatmap (`heatmap-routes.ts`) · telegram LINK
 * (`telegram-bot.ts`) · tokens (`token-routes.ts`) · brokered Google
 * (`connect-google.ts`) · the six native GitHub routes (here, and
 * `github-status.ts`).
 *
 * `X-Owner-Token` IS GONE — deleted, not bypassed (`docs/DESIGN.md` §7.2).
 * Until Phase 2 it was the ENTIRE authorization of this service: one shared
 * secret in `CONNECT_OWNER_TOKEN`, never minted, never rotated, never per-user,
 * injected in production only for `OWNER_EMAIL` and handed to the browser in
 * clear by a `GET /connect/local-token` route that is deleted with it. Holding
 * the secret proved somebody held the secret; it never proved who they were,
 * and it is what made Convertlyft single-owner. Nothing in this process reads
 * that header any more, and `scripts/tests/no-owner-token.test.ts` fails the
 * build if it comes back.
 *
 * WHAT IS DELIBERATELY NOT ROLE-GATED, each carrying its own credential
 * instead, because its caller cannot present a cookie: the GitHub App callback
 * (signed 15-minute state) and webhook (GitHub's HMAC), the Telegram webhook
 * (`secret_token`), `/auth/*` (the dashboard sign-in — OAuth start and callback
 * are top-level browser navigations gated by the signed state and the
 * allowlist, and the callback mints an in-memory session token the SPA presents
 * as a Bearer to /auth/session and /auth/logout), and `/health`. Moving any of
 * those below the role gate breaks the integration it serves; each has a
 * committed test that fails if somebody does.
 *
 * CUSTODY. Two custodies are served. NATIVE github: installation tokens are
 * minted from our App's private key, cached in memory, never persisted, never
 * logged. BROKERED Google providers (Search Console, Business Profile): the
 * row mirrors Pipedream, and every Google read rides the Connect Proxy, which
 * injects the tenant's OAuth credentials server-side — no token ever enters
 * this process and include_credentials is never called. The accounts live in
 * Pipedream's PRODUCTION pool: config.environment defaults to 'production'
 * and pins the x-pd-environment header on every broker call (PIPEDREAM_ENV
 * is absent on this machine; a development default would read the empty dev
 * pool and report everything disconnected).
 */

import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { destinationEmailSender } from './lib/destination-email-sender.ts';
import { connectConfig, dashboardDatabaseUrl, githubAppConfigured, resolveEnv, type ConnectConfig, type EnvMap } from './lib/config.ts';
import { createSessionStore, handleAuthRoute, authProviderConfigured } from './lib/auth.ts';
import {
  disconnectConnection,
  listConnections,
  markNeedsReauth,
  pgStore,
  setConnectionAsset,
  type PgDriver,
} from './lib/connections-store.ts';
import { listInstallationRepositories, mintInstallationToken, type MintOptions } from './lib/connect-native.ts';
import { handleBoardRoute } from './lib/board-routes.ts';
import { handleTodoRoute } from './lib/todo-routes.ts';
import { handleFixRoute } from './lib/fix-routes.ts';
import { createMemberWorkspaces, createRequireRole } from './lib/authz.ts';
import { handleTeamRoute } from './lib/team-routes.ts';
import { handleBriefAccessRoute } from './lib/brief-access-routes.ts';
import { handleTokenRoute } from './lib/token-routes.ts';
import { handleFunnelRoute } from './lib/funnel-routes.ts';
import { handleTelegramLink, handleTelegramWebhook } from './lib/telegram-bot.ts';
import { handleAlertRoute } from './lib/alert-routes.ts';
import { handleDestinationRoute } from './lib/destination-routes.ts';
import { handleSwapRoute } from './lib/swap-routes.ts';
import { readSite } from './lib/install-verify.ts';
import { handleHeatmapRoute } from './lib/heatmap-routes.ts';
import { handleDigestPrefRoute } from './lib/digest-pref-routes.ts';
import { handleHomeTileRoute } from './lib/home-tile-routes.ts';
import { handleNotificationRoute } from './lib/notification-routes.ts';
import { handleInstallRoute } from './lib/install-routes.ts';
import { handleBillingRoute } from './lib/billing-routes.ts';
import { handleBillingChangeRoute } from './lib/billing-change-route.ts';
import { handleBillingAutoScaleRoute } from './lib/billing-auto-scale-route.ts';
import { handlePromoRoute } from './lib/promo-routes.ts';
import { handleBillingDowngradeRoute } from './lib/billing-downgrade-route.ts';
import { handleAccountLeaveRoute } from './lib/account-leave-route.ts';
import { handleUsageRoute } from './lib/usage-route.ts';
import { PAID_PLANS_OPEN } from './lib/early-access.ts';
import { handleStripeRoute } from './lib/stripe-routes.ts';
import { stripeEnv, testKeyInProduction } from './lib/stripe-env.ts';
import { handleAskRoute } from './lib/ask-routes.ts';
import { handleAskRunnerRoute } from './lib/ask-runner-routes.ts';
import { handleAskConversationRoute } from './lib/ask-conversation-routes.ts';
import { handleContentRoute } from './lib/content-routes.ts';
import { handleErrorsRoute } from './lib/errors-routes.ts';
import { handleBusinessFactsRoute } from './lib/business-facts-routes.ts';
import { handlePageTypeRoute } from './lib/page-type-routes.ts';
import { handleRecordingPathRoute } from './lib/recording-path-routes.ts';
import { handleFormPurposeRoute } from './lib/form-purpose-routes.ts';
import { handleEventMeaningRoute } from './lib/event-meaning-routes.ts';
import { handleResultCountingRoute } from './lib/result-counting-routes.ts';
import { handleDeviceMarkRoute } from './lib/device-mark-routes.ts';
import { handleReviewRoute } from './lib/review-routes.ts';
import { handleDeskRoute } from './lib/desk-routes.ts';
import { handleErrorBriefLinkRoute, handleErrorBriefRoute } from './lib/error-brief-routes.ts';
import { handleErrorFixRoute, openErrorFix } from './lib/error-fix-draft.ts';
import type { ProposalRow } from '../../packages/db/src/proposals.ts';
import { handleGuideRoute } from './lib/ask-guide.ts';
import { createInstallState, installUrl } from './lib/github-install.ts';
import { handleGithubRoute } from './lib/github-routes.ts';
import { handleGithubStatus } from './lib/github-status.ts';
import { push as githubPush, repoClientFor, scan as githubScan } from './lib/github-ops.ts';
// C12 (SPEED-SCALE-BUILD): repo-scan-run pulls the TypeScript compiler; it is
// loaded on the first scan or fix, never at cold start (scanModule below).
import { handleBrokeredRoute } from './lib/connect-google.ts';
import { handleGscStoredRoute } from './lib/gsc-stored.ts';
import { handleGscPerformanceRoute } from './lib/gsc-performance.ts';
import { pipedreamConfigured } from './lib/pipedream.ts';
import { vendorUrl } from './lib/vendor-endpoints.ts';
// D23 / §13a. A zero-dependency leaf, reached by relative path the same way
// every other `packages/db` import in this service is.
import { captureAndSend, captureSignal, installProcessCapture } from '../../packages/db/src/server-errors.ts';
import { pgSsl } from '../../packages/db/src/supabase-tls.ts'; // pinned Supabase CA for Supabase hosts (CVL-SEC-01)
import { GITHUB_CONNECTOR } from '../../packages/db/src/features.ts';

/** The name this service answers to in a captured error record. */
const SERVICE = 'connect';
// CONNECT_PORT lets a second copy run beside one already holding 8788 (a
// stale service from another session); the vite dev proxy reads the same name.
/** The GitHub connector's owner-initiated routes, closed while `GITHUB_CONNECTOR` is off. */
const GITHUB_OFF_ROUTES = /^\/connect\/github\/(install|link|asset|push|scan|status)$/;
const PORT = Number(process.env.CONNECT_PORT) || 8788;
const HOST = '127.0.0.1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPO_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const MAX_BODY = 64 * 1024;

/**
 * CORS, loopback-scoped. The Vite dev app (localhost:3000) calls this service
 * cross-origin; the channels page cannot work without it. The allow-list is
 * the two spellings of the preview origin and nothing else — no wildcard, and
 * NO `Access-Control-Allow-Credentials`, so no cross-origin call can carry the
 * `__Host-cvl_account` cookie. That is deliberate and it has a consequence worth
 * knowing: on loopback the preview reaches this service cross-origin, so it
 * sends no cookie, so every role-gated route answers 401 there
 * (`docs/BUILD-PROGRESS.md` C1). Local dev gets a real identity when signup
 * lands; adding the credentialed CORS header instead would make a malicious
 * page's fetch of 127.0.0.1 carry the owner's session.
 *
 * `X-Owner-Token` used to be in the allow-list. It is gone with the header
 * (`docs/DESIGN.md` §7.2); a preflight that still asks for it is simply not
 * granted it. GitHub's own calls (callback redirect, webhook) carry no Origin
 * and are untouched.
 */
const PREVIEW_ORIGINS = new Set(['http://localhost:3000', 'http://127.0.0.1:3000']);

function applyCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin || !PREVIEW_ORIGINS.has(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

export interface ConnectServerDeps {
  env: EnvMap;
  store: PgDriver;
  fetchImpl?: typeof fetch;
  /**
   * Name resolution for the install flow's SSRF guard. A test injects it to
   * decide what a fixture hostname resolves to; nothing else sets it, and the
   * guard runs either way. Switching the guard OFF is not offered on purpose.
   */
  installLookup?: (hostname: string) => Promise<string[]>;
  /**
   * The same injection, for the DESTINATIONS lane's outgoing webhook. Kept
   * separate from `installLookup` because the two guards protect different
   * things — install reads the OWNER's site, a destination posts a finding at
   * an address the owner typed — and a test that wants to allow one must not
   * have to allow the other.
   */
  destinationLookup?: (hostname: string) => Promise<string[]>;
  /** Test-only dial for the outgoing webhook. Unset in production, where the
   *  webhook always goes through `pinnedFetch`, never `fetchImpl`. */
  destinationFetch?: typeof fetch;
  /**
   * How a destination sends mail. Injected so a test never sends real mail, and
   * ABSENT rather than defaulted when nothing is configured: an email
   * destination then reports that email is not set up, instead of silently
   * failing at a provider.
   */
  sendEmail?: (message: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /**
   * The early-access switch, for a test that needs the OTHER position. Nothing
   * else sets it: the running service reads `PAID_PLANS_OPEN` in
   * `lib/early-access.ts`, which is the one place to open paid plans.
   */
  paidPlansOpen?: boolean;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage, cap: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown> | null> {
  const raw = await readBody(req, MAX_BODY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * THE `ws` SEAM — and the reason the membership check has to live in THIS
 * process rather than in the wrapper in front of it.
 *
 * `ws` is resolved BODY-FIRST here, and the SPA puts it in the body on every
 * [removed when published: a note that named a real site or a private business detail]
 * `HeatmapGrid.jsx:194`, `AlertsGrid.jsx:328`). The production wrapper
 * `staging/api/connect/[provider].mjs:92-96` inspects `?ws=` ONLY — its own
 * sibling says why at `staging/api/seo/[[...path]].mjs:73`: "ws rides the JSON
 * body, which this wrapper does not consume". A wrapper that consumed the body
 * could not then hand the stream to the delegate, so this is structural, not an
 * oversight.
 *
 * MEASURED CONSEQUENCE: the wrapper's `workspaceAllowed` branch has never once
 * executed on a write. Every membership check has to be applied where the
 * workspace is actually resolved, which is here — see `lib/authz.ts`.
 */
function workspaceFrom(url: URL, body: Record<string, unknown> | null): string | null {
  const ws = (body?.ws ?? url.searchParams.get('ws') ?? '') as string;
  return typeof ws === 'string' && UUID_RE.test(ws) ? ws : null;
}

// CVL-647: the Vercel wrapper (staging/api/connect/[provider].mjs) awaits this before it returns (no waitUntil).
export { settlesWritten } from './lib/openrouter-generation.ts';

export function createConnectServer(deps: ConnectServerDeps): http.Server {
  const { env, store } = deps;
  const config = connectConfig(env);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const mintOpts: MintOptions = { env, fetchImpl };
  // WHERE THE INSTALL CALLBACK SENDS THE OWNER BACK TO. OBS-38(c).
  //
  // The local preview answers on BOTH http://localhost:3000 and
  // http://127.0.0.1:3000, `previewBaseUrl` defaults to the first, and a
  // browser treats them as different origins. So somebody working on 127.0.0.1
  // finished the GitHub install and was returned to an origin holding none of
  // their per-origin state, and the reward for connecting was a signed-out page.
  //
  // The origin is NOT carried in the signed `state`: that value is
  // `workspaceId.userId.nonce.issuedAt.digest`, split on '.' and refused unless
  // it has exactly five parts, and `127.0.0.1:3000` is made of dots. Re-cutting a
  // signed token format, with an escaping rule and every in-flight state
  // invalidated, is not a price worth paying for a local convenience.
  //
  // Instead: remember the Origin of the request that STARTS the install. It is
  // recorded in `POST /connect/github/install` — the browser about to be sent to
  // github.com and then redirected back is the very one that called it — and only
  // when that Origin is one of the two allowlisted preview spellings, so this can
  // never name a place `applyCors` would not have accepted anyway. In memory,
  // per instance.
  //
  // IT USED TO BE RECORDED IN `GET /connect/local-token`, which was the route
  // that handed the browser the `X-Owner-Token` secret. That route is deleted
  // with the secret (`docs/DESIGN.md` §7.2), so the writer moved to the request
  // that actually causes the redirect — which is the more direct signal, and one
  // that survives on any origin, not just a token-fetching one.
  //
  // ONLY WHEN THE DEFAULT IS IN PLAY. A configured PREVIEW_BASE_URL always
  // wins, so staging and production are untouched.
  const previewBaseIsDefault = !env.PREVIEW_BASE_URL;
  let lastPreviewOrigin: string | null = null;
  // `ws` once the signed state has named the site (Connections redesign, app
  // audit 2026-09-30): without it the browser landed on the first site in its
  // list and read GitHub's outcome over another site's row.
  const back = (res: http.ServerResponse, outcome: string, ws?: string): void => {
    const target = (previewBaseIsDefault && lastPreviewOrigin) || config.previewBaseUrl;
    const site = ws ? `ws=${encodeURIComponent(ws)}&` : '';
    res.writeHead(302, { Location: `${target}/#/channels?${site}github=${outcome}` });
    res.end();
  };

  // THE ROLE GATE (Phase 2, docs/DESIGN.md §7.2). Built once per server so the
  // `__Host-cvl_account` verification and the `workspace_members` read share this
  // instance's env and pool. Handed to a route family only when that family has
  // its three refusal cases committed — the shared-secret gate below stays in
  // front of every family that does not yet.
  const requireRole = createRequireRole({ store, env });
  const memberWorkspaces = createMemberWorkspaces({ store, env });

  const brokeredDeps = { env, config, store, fetchImpl, readJson, workspaceFrom, requireRole };
  const tokenDeps = { store, readJson, workspaceFrom, requireRole };
  // Settings → Team (TEAM-INVITES S3): who is on the workspace, and every change to it.
  const teamDeps = {
    env,
    store,
    readJson,
    workspaceFrom,
    requireRole,
    appBaseUrl: config.previewBaseUrl,
    sendEmail: deps.sendEmail,
  };
  const githubDeps = { env, config, store, fetchImpl, readBody, back, json, requireRole };
  const opsDeps = { store, config, env, fetchImpl, mintOpts, json };
  const boardDeps = { store, readJson, workspaceFrom, requireRole, memberWorkspaces };
  /**
   * S18 — the repository, for the two fix routes that now touch one.
   *
   * Built here rather than inside `fix-routes.ts` for the same reason
   * `contentDeps.repoFor` is: this file owns the GitHub custody, the vault and
   * the config gate, and a second copy of "which repository is this
   * workspace's" would be a second answer to it.
   *
   * `null` FOR A SITE WITH NO REPOSITORY IS THE ORDINARY CASE. Approval then
   * does exactly what it did before — releases the blocks for the owner to
   * copy — so a site with no repository is never worse off than it was.
   */
  const scanModule = () => import('./lib/reports/repo-scan-run.ts');
  async function repoContextFor(ws: string) {
    // Owner ruling 2026-10-14: no draft pull requests. Approval releases the blocks, as for a site with no repository.
    if (!GITHUB_CONNECTOR) return null;
    if (!(githubAppConfigured(env) || (await brokeredGithub(ws)))) return null;
    const resolved = await repoClientFor(ws, opsDeps);
    if ('error' in resolved) return null;
    return (await scanModule()).repoContextOf(resolved.client, resolved.target);
  }
  const fixDeps = {
    store,
    readJson,
    workspaceFrom,
    requireRole,
    repoContext: repoContextFor,
    rescan: async (ws: string, ruleId: string, path: string) => {
      const resolved = await repoClientFor(ws, opsDeps);
      if ('error' in resolved) return null;
      return (await scanModule()).openScanBatch(resolved.client, resolved.target, ruleId, path);
    },
    // Task 16: an approved "Draft a fix" opens its draft pull request. A refusal is thrown by the
    // route, so a repository we could not reach leaves the proposal `apply_failed`, never `applied`.
    // Off with the GitHub connector (features.ts): an error-fix proposal then approves like any other.
    errorFix: !GITHUB_CONNECTOR ? undefined : async (ws: string, proposal: ProposalRow) => {
      const resolved = await repoForErrors(ws);
      if ('error' in resolved) return { opened: false, reason: `the repository could not be reached (${resolved.error})` };
      return openErrorFix(resolved.client, resolved.target, proposal);
    },
  };
  // `env` + `fetchImpl` for one read: a cold-start suggestion's page facts from the crawler (PT17).
  const funnelDeps = { store, readJson, workspaceFrom, requireRole, env, fetchImpl };
  // `requireRole` here serves `handleTelegramLink` ONLY. The webhook is mounted
  // above the gate and authenticates with Telegram's `secret_token` header;
  // nothing in that path reads a cookie.
  const telegramDeps = { env, store, fetchImpl, readJson, workspaceFrom, requireRole };
  const alertDeps = { store, readJson, workspaceFrom, requireRole };
  // Swaps (docs/DESIGN.md §10c). Same four dependencies as alerts: this room
  // writes rows and compiles them into the tag, and needs nothing else.
  // `env` joined for ONE route: /connect/swaps/preview verifies a signed token
  // instead of a session, because a preview is opened on the CUSTOMER'S domain
  // where our cookie does not exist (§6.6).
  // G3: the test builder reads one page of the owner's site through the same
  // SSRF-pinned reader the install check uses.
  const swapDeps = {
    store,
    readJson,
    workspaceFrom,
    requireRole,
    env,
    fetchImpl,
    readPage: async (pageUrl: string) => {
      const read = await readSite(pageUrl, deps.fetchImpl, deps.installLookup); // undefined = the pinned default (SEC-03)
      return read.ok ? { ok: true as const, html: read.read.html } : { ok: false as const, fault: read.fault };
    },
  };
  // Destinations (docs/DESIGN.md §10b). `appBaseUrl` is the dashboard's own
  // origin and is the ONLY thing that can put an honest link inside a delivered
  // message — a payload built without it carries `links.room: null` rather than
  // a guessed URL, which is the reading `destination-payload.ts` enforces.
  const destinationDeps = {
    store,
    env,
    fetchImpl,
    readJson,
    workspaceFrom,
    requireRole,
    lookup: deps.destinationLookup,
    webhookFetch: deps.destinationFetch,
    sendEmail: deps.sendEmail ?? destinationEmailSender(env),
    appBaseUrl: config.previewBaseUrl,
  };
  const heatmapDeps = { store, readJson, workspaceFrom, requireRole };
  // Billing (docs/DESIGN.md §9, D4). OWNER on both routes, the read included —
  // §7.2 puts billing on the owner side, so a read-only member is refused here
  // where they are allowed on every other read in this service.
  //
  // THE LIVE-KEY GUARD RUNS HERE, WHILE THE SERVER IS BEING ASSEMBLED, so a
  // live Stripe key throws before a socket is ever listened on. The owner
  // supplied a TEST account on 2026-08-27 (reversing D2 and the last clause of
  // §9); this build can only ever move test money, and `stripe-env.ts` makes
  // that a property of the process rather than of somebody remembering.
  // `null` = no test key configured, and the checkout route then answers 503.
  // The guard follows the same switch the routes do (an injected one in tests).
  const stripe = stripeEnv(env, deps.paidPlansOpen ?? PAID_PLANS_OPEN);
  // CVL-400 row 28: payments are off, loudly — a page, not a boot failure that would take every connect route down.
  // Re-said every 5 minutes while it holds: the rule's window is 15, and one signal per boot would read
  // as RECOVERED on a still-wrong key. unref: never keeps a process alive by itself.
  if (testKeyInProduction(env, deps.paidPlansOpen ?? PAID_PLANS_OPEN)) {
    const say = () => void captureSignal(SERVICE, 'stripe.test_key_in_production', {});
    say();
    setInterval(say, 5 * 60_000).unref();
  }
  const billingDeps = {
    store,
    readJson,
    workspaceFrom,
    requireRole,
    stripe,
    fetchImpl,
    appBaseUrl: config.previewBaseUrl,
    paidPlansOpen: deps.paidPlansOpen ?? PAID_PLANS_OPEN,
  };
  // The route api.stripe.com calls. Mounted above the role gate with the
  // GitHub and Telegram webhooks — see `lib/stripe-routes.ts` for why, and for
  // why nothing in it may gain a role check.
  const stripeDeps = { store, stripe, readBody, json, cronSecret: env.CRON_SECRET ?? null, fetchImpl, paidPlansOpen: deps.paidPlansOpen ?? PAID_PLANS_OPEN };
  // Install (docs/DESIGN.md §8). `fetchImpl` is injected so a test never
  // reaches the owner's site or the collector; `collector` so a staging
  // deployment verifies against its own.
  const installDeps = {
    store,
    readJson,
    workspaceFrom,
    requireRole,
    fetchImpl: deps.fetchImpl, // undefined = the pinned default (SEC-03)
    collector: env.CONVERTLYFT_INGEST_URL || undefined,
    // The SSRF guard's name resolution. Injected only so a test can say what a
    // fixture hostname resolves to; the guard itself always runs.
    lookup: deps.installLookup,
  };
  // memberWorkspaces: the turn runner's seat check (lib/ask-runner-routes.ts), which raises no security signal on a 404 poll.
  const askDeps = { env, store, fetchImpl, readJson, workspaceFrom, requireRole, memberWorkspaces };
  // The SEO content tab: drafts over the crawl, and the push that opens a
  // draft pull request through the same GitHub App vault the push route uses.
  const contentDeps = {
    env, store, fetchImpl, readJson, workspaceFrom, requireRole,
    repoFor: async (ws: string) =>
      !GITHUB_CONNECTOR
        ? { status: 404, error: 'not_found' }
        : githubAppConfigured(env) || (await brokeredGithub(ws))
        ? repoClientFor(ws, opsDeps)
        : { status: 503, error: 'github_app_not_configured' },
  };
  // The Errors room's triage writes (Task 8): set aside/bring back, "whose code is this", owner
  // rules, merge/unmerge, the "It's live" fix marker, similar-issue suggestions.
  const errorsDeps = { store, readJson, workspaceFrom, requireRole };
  // "Mark this device as mine" (Task 5): `env` for the signing secret, read per request.
  const deviceMarkDeps = { env, store, readJson, workspaceFrom, requireRole };
  const reviewDeps = { env, store, readJson, workspaceFrom, requireRole };
  // The doors (Task 15): the issue detail, the signed brief link and the brief behind it. `env` for the
  // [removed when published: a note that named a real site or a private business detail]
  // through the same SSRF guard and the same injected resolver the install flow uses.
  const errorBriefDeps = {
    env, store, readJson, workspaceFrom, requireRole,
    environment: config.environment,
    scrape: { fetchImpl: deps.fetchImpl, lookup: deps.installLookup }, // undefined = pinned (SEC-03)
    repoFor: repoForErrors,
  };
  // "Draft a fix" (Task 16): the repository the error's stack files are read from, the model the patch
  // is written by (`fetchImpl`, `env.OPENROUTER_API_KEY`), and the same source-map scrape as the detail.
  const errorFixDeps = { ...errorBriefDeps, fetchImpl };
  /** The repository an error fix is drafted against and opened on: `contentDeps.repoFor`'s custody gate. */
  async function repoForErrors(ws: string) {
    if (!GITHUB_CONNECTOR) return { status: 404, error: 'not_found' };
    return githubAppConfigured(env) || (await brokeredGithub(ws))
      ? repoClientFor(ws, opsDeps)
      : { status: 503, error: 'github_app_not_configured' };
  }
  // The anonymous guide (D11): no workspace, no role — its own quota instead.
  const guideDeps = { env, store, fetchImpl, readJson };
  // The sign-in sessions: memory only, per server instance — a restart is a
  // re-login, and no token ever touches the database.
  const sessions = createSessionStore();
  const authDeps = { env, config, fetchImpl, sessions };

  /** The connected native github row for `ws`, or the JSON refusal to send. */
  async function connectedRow(ws: string) {
    const rows = await listConnections(store, ws, config.environment);
    const row = rows.find((r) => r.provider === 'github');
    if (row?.status !== 'connected' || !row.account_ref) return { row: null };
    return { row };
  }

  /**
   * S14 — is this workspace's github row in PIPEDREAM custody?
   *
   * `/connect/github/{asset,revoke,push,scan}` are ONE address for two lanes:
   * the dashboard and Ask call them without knowing which custody a workspace
   * is in, and the row decides. The private GitHub App's handlers below stay
   * exactly as they were for a native row and for no row at all.
   */
  async function brokeredGithub(ws: string): Promise<boolean> {
    const rows = await listConnections(store, ws, config.environment);
    return rows.find((r) => r.provider === 'github')?.custody === 'pipedream';
  }

  /**
   * Hand a github request to the brokered handler when the row is Pipedream's.
   * Called AFTER this route's own role check, and the brokered handler checks
   * again — the same right, twice, rather than once somewhere easy to move.
   * The body was already read here and a request stream reads once, so it is
   * passed down instead of re-read.
   */
  async function toBrokeredGithub(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    ws: string,
    body: Record<string, unknown> | null,
  ): Promise<boolean> {
    if (!(await brokeredGithub(ws))) return false;
    return handleBrokeredRoute(req, res, url, { ...brokeredDeps, readJson: async () => body });
  }

  /** A fresh installation-repository enumeration, with the vault's own error
   *  classification: revoked flips the row and reads needs_reauth; anything
   *  else is unavailable. Minting first classifies; the enumeration then rides
   *  the cache, so one call = one mint. */
  async function enumerate(accountRef: string, ws: string) {
    const minted = await mintInstallationToken(accountRef, mintOpts);
    if (!minted.ok) {
      if (minted.reason === 'revoked') {
        await markNeedsReauth(store, ws, 'github', config.environment);
        return { status: 409 as const, body: { status: 'needs_reauth' } };
      }
      return { status: 409 as const, body: { status: 'unavailable' } };
    }
    try {
      const choices = await listInstallationRepositories(accountRef, mintOpts);
      return { status: 200 as const, choices };
    } catch {
      return { status: 409 as const, body: { status: 'unavailable' } };
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const path = url.pathname;
    const method = req.method ?? 'GET';
    try {
      applyCors(req, res);
      // Browser preflight: not an action, never token-gated, nothing to log.
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      // BOTH SPELLINGS, because the two environments reach this service by
      // two different routes. On loopback the dashboard talks to
      // `http://127.0.0.1:8788` directly and `/health` is the whole path. On a
      // deployed origin every call goes through the `/connect/:path*` rewrite,
      // so a path outside that mount cannot reach this service at all — which
      // is why the deployed Connections page read the probe as a dead service
      // (measured on staging, 2026-08-25). Keeping `/health` as well leaves the
      // loopback spelling and the startup banner below untouched.
      if ((path === '/health' || path === '/connect/health') && method === 'GET') {
        json(res, 200, { ok: true });
        return;
      }
      // The two routes GitHub sends here: the App install callback and the
      // webhook. Kept in lib/github-routes.ts, same shape as the handlers
      // below — false for any path not its own. The webhook is GitHub's
      // server and has no cookie, so its gate is GitHub's HMAC over the raw
      // body. The callback is the person's OWN BROWSER coming back from
      // github.com (a top-level GET, so our SameSite=Lax cookie rides along):
      // it requires that session, the same account the signed state names,
      // and the `connections` right — refusing with a redirect, not a 401.
      if (await handleGithubRoute(req, res, url, githubDeps)) return;
      // THE GITHUB CONNECTOR IS OFF (owner ruling 2026-10-14; packages/db/src/features.ts). Every route an
      // owner or agent would use to connect GitHub or open a draft pull request answers 404, as if it did
      // not exist; the status read answers "nothing linked". Left working: GitHub's own webhook and
      // callback (above) and /connect/github/revoke, so a past installation can still be disconnected.
      // The handlers below stay as they are — dormant, not deleted.
      if (!GITHUB_CONNECTOR && GITHUB_OFF_ROUTES.test(path)) {
        return path === '/connect/github/status' && method === 'GET'
          ? json(res, 200, { row: null })
          : json(res, 404, { error: 'not_found' });
      }
      // The route TELEGRAM ITSELF calls. Above the owner gate for the same
      // reason the GitHub webhook is: api.telegram.org cannot present an
      // owner token. Its own gate is the secret_token header set at
      // setWebhook time — wrong or missing means a 401 and nothing else.
      if (await handleTelegramWebhook(req, res, url, telegramDeps)) return;
      // The route STRIPE ITSELF calls, above the owner gate for the same reason
      // the two above it are: api.stripe.com holds no cookie and cannot be made
      // to. Its own gate is the HMAC over the raw body plus the timestamp
      // Stripe signed with it; unconfigured or unsigned means a refusal and
      // nothing is posted. It is the ONLY thing in this service that adds
      // credits.
      if (await handleStripeRoute(req, res, url, stripeDeps)) return;
      // The full fix brief behind a signed, expiring link (Task 15), above the session-gated routes for
      // the reason the three above it are: the AI tool a developer deep link lands in holds no
      // Convertlyft session. Its gate is the link's own HMAC; GET on its one exact path, nothing else.
      if (await handleErrorBriefLinkRoute(req, res, url, errorBriefDeps)) return;
      // The dashboard sign-in: OAuth start/callback (browser navigations,
      // state + allowlist gated) and the session/logout Bearer checks. Sits
      // before the owner-token gate on purpose — a signed-out owner has no
      // owner token either, and this is how they get in.
      if (await handleAuthRoute(req, res, url, authDeps)) return;

      // The card's own live read of its connection row. Read-only, cheap and
      // uncached, so the GitHub card can poll it the way the Google cards poll
      // /connect/channels — which is what stops the page showing "connected"
      // and "Not connected" at once for thirty seconds after the callback.
      if (await handleGithubStatus(req, res, url, { config, store, json, workspaceFrom, requireRole })) return;

      /**
       * THE NATIVE GITHUB ROUTES, ALL SIX, NOW ROLE-GATED.
       *
       * `docs/design/AUTHZ-INVENTORY.md` §1 puts `POST /connect/github/push` at
       * the top of its table — "a commit + PR on the customer's repo" — and
       * every one of them had NO membership check of any kind. They are gated
       * one by one rather than by a shared prefix rule on purpose: the two
       * routes GITHUB ITSELF calls sit under the same `/connect/github/` prefix
       * and are mounted ABOVE this gate deliberately (signed state; GitHub's
       * HMAC), so a prefix rule here would either miss them or break them.
       *
       * Writes require `owner`; the two reads (`status`, `asset`) require
       * `member`. Each check goes BEFORE the route's own configuration and
       * field checks, so a refusal never tells a stranger whether our GitHub
       * App is set up or whether a workspace is connected.
       */
      if (path === '/connect/github/install' && method === 'POST') {
        const body = await readJson(req);
        const ws = workspaceFrom(url, body);
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        const authz = await requireRole(req, ws, 'connections');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        // Our own missing configuration, said as such: the owner did nothing
        // wrong and there is nothing for them to retry.
        if (!githubAppConfigured(env) || !env.CONNECT_STATE_SECRET) {
          return json(res, 503, { error: 'github_app_not_configured' });
        }
        // Where `back()` will send this browser after github.com returns it.
        // Recorded only for an allowlisted preview spelling, and only after the
        // role check, so an unauthenticated request cannot steer a later
        // redirect. See the `lastPreviewOrigin` docblock above.
        const startOrigin = req.headers.origin;
        if (startOrigin && PREVIEW_ORIGINS.has(startOrigin)) lastPreviewOrigin = startOrigin;
        // The state names the account starting the install; the callback binds
        // only for that same signed-in account (lib/github-routes.ts).
        const state = createInstallState(ws, authz.account.userId, Date.now(), env);
        const url2 = state === null ? null : installUrl(state, env);
        if (url2 === null) return json(res, 503, { error: 'github_app_not_configured' });
        // Minting never creates a row: the connections row appears only when
        // the callback confirms an installation actually happened.
        return json(res, 200, { install_url: url2 });
      }

      if (path === '/connect/github/asset' && method === 'GET') {
        const ws = workspaceFrom(url, null);
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        // A read — but one that MINTS AN INSTALLATION TOKEN and calls GitHub,
        // so the check goes in front of `enumerate` rather than beside it.
        const authz = await requireRole(req, ws, 'member');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        if (await toBrokeredGithub(req, res, url, ws, null)) return;
        const { row } = await connectedRow(ws);
        if (!row?.account_ref) return json(res, 409, { error: 'not_connected' });
        const listed = await enumerate(row.account_ref, ws);
        if (listed.status !== 200) return json(res, listed.status, listed.body);
        return json(res, 200, {
          asset_ref: row.asset_ref,
          asset_label: row.asset_label,
          choices: listed.choices,
        });
      }

      if (path === '/connect/github/asset' && method === 'POST') {
        const body = await readJson(req);
        const ws = workspaceFrom(url, body);
        const assetRef = body?.asset_ref;
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        const authz = await requireRole(req, ws, 'connections');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        if (typeof assetRef !== 'string' || !REPO_RE.test(assetRef)) {
          return json(res, 400, { error: 'invalid_asset' });
        }
        if (await toBrokeredGithub(req, res, url, ws, body)) return;
        const { row } = await connectedRow(ws);
        if (!row?.account_ref) return json(res, 409, { error: 'not_connected' });
        // Validated against a FRESH enumeration: the row can only ever name a
        // repository the installation really exposes. The label stored is the
        // enumeration's own, never the client's — the same rule the old app's
        // selection route kept.
        const listed = await enumerate(row.account_ref, ws);
        if (listed.status !== 200) return json(res, listed.status, listed.body);
        const choice = listed.choices?.find((c) => c.id === assetRef);
        if (!choice) return json(res, 400, { error: 'invalid_asset' });
        const stored = await setConnectionAsset(
          store, ws, 'github', config.environment, choice.id, choice.label, row.account_ref,
        );
        // The account-guarded write matched nothing: a reconnect rebound the
        // row mid-request. Never claim success for a write that did not land.
        if (!stored) return json(res, 409, { error: 'not_connected' });
        return json(res, 200, { asset_ref: choice.id, asset_label: choice.label });
      }

      if (path === '/connect/github/push' && method === 'POST') {
        const body = await readJson(req);
        const ws = workspaceFrom(url, body);
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        // THE HIGHEST-CONSEQUENCE WRITE IN THIS SERVICE: a commit and a draft
        // pull request on the CUSTOMER'S repository, under our App's
        // installation token. Refused here, before `githubPush` mints anything
        // — so a refused caller makes no request to api.github.com at all.
        const authz = await requireRole(req, ws, 'repo_write');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        // The App's configuration is the NATIVE lane's. A Pipedream-custody row
        // never needs it, and must not be told our App is the problem.
        if (!githubAppConfigured(env) && !(await brokeredGithub(ws))) {
          return json(res, 503, { error: 'github_app_not_configured' });
        }
        return githubPush(ws, res, opsDeps, body?.asset_ref);
      }

      if (path === '/connect/github/scan' && method === 'POST') {
        const body = await readJson(req);
        const ws = workspaceFrom(url, body);
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        // Reads the customer's repository AND opens a draft fix PR per finding.
        const authz = await requireRole(req, ws, 'repo_write');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        if (!githubAppConfigured(env) && !(await brokeredGithub(ws))) {
          return json(res, 503, { error: 'github_app_not_configured' });
        }
        return githubScan(ws, res, opsDeps, body?.asset_ref);
      }

      if (path === '/connect/github/revoke' && method === 'POST') {
        const body = await readJson(req);
        const ws = workspaceFrom(url, body);
        if (!ws) return json(res, 400, { error: 'bad_workspace' });
        const authz = await requireRole(req, ws, 'connections');
        if (!authz.ok) return json(res, authz.status, { error: authz.error });
        // S14: a Pipedream-custody row is revoked at Pipedream — the account is
        // deleted there, which the App path below cannot do and says so.
        if (await toBrokeredGithub(req, res, url, ws, body)) return;
        await disconnectConnection(store, ws, 'github', config.environment);
        // WE CANNOT UNINSTALL THE APP FOR THEM, AND WE DO NOT PRETEND TO. The
        // installation lives in the owner's own GitHub account; removing it is
        // their action on their settings page. Nothing here can be half-done,
        // so revoke_incomplete is always false on the native path.
        return json(res, 200, {
          revoke_incomplete: false,
          removal_url: vendorUrl('github_web', '/settings/installations'),
          note:
            'Convertlyft is disconnected here. To finish, uninstall the GitHub App at the removal_url — ' +
            'only you can. The snippet already merged into your repository stays installed; ' +
            'remove that line to stop tracking.',
        });
      }

      // API token management: mint, list, revoke. Kept in lib/token-routes.ts,
      // same shape as the handlers below — false for any path not its own.
      // Minting is an OWNER action and lives behind this gate deliberately: a
      // credential must never be able to mint another one, so the mint route is
      // not on mcp-server, which authenticates credentials and nothing else.
      if (await handleTokenRoute(req, res, url, tokenDeps)) return;

      // Settings → Team: the roster and every change to it. lib/team-routes.ts.
      if (await handleTeamRoute(req, res, url, teamDeps)) return;
      // CVL-388 S28-b: a writer invited, with sign-in, to one brief (dark behind CVL_WRITER_INVITES). lib/brief-access-routes.ts.
      if (await handleBriefAccessRoute(req, res, url, teamDeps)) return;

      // The dashboard's own two writes: how the owner handled a finding, and
      // their ticket board. Kept in lib/board-routes.ts, same shape as the
      // brokered handler below — it answers false for any path not its own.
      if (await handleBoardRoute(req, res, url, boardDeps)) return;
      // CVL-388 S9: What to do's to-dos and the owner's marks (lib/todo-routes.ts).
      if (await handleTodoRoute(req, res, url, boardDeps)) return;

      // The one fix pipeline (S17): send, approve, dismiss, reopen, and the
      // Copy press that is the apply on a copy-ready site. lib/fix-routes.ts,
      // same shape — false for any path not its own.
      if (await handleFixRoute(req, res, url, fixDeps)) return;

      // The Funnels page: the workspace's named funnels and the suggestion
      // read. Kept in lib/funnel-routes.ts, same shape — false for any path
      // not its own.
      if (await handleFunnelRoute(req, res, url, funnelDeps)) return;
      // Owner-gated Telegram linking: mint the one-time connect code, read
      // linked state, disconnect.
      if (await handleTelegramLink(req, res, url, telegramDeps)) return;

      // The Alerts page: enable, disable, dismiss, snooze, add, and the
      // uncached read-after-write. Writes alert_rules and NOTHING else —
      // alert_notifications is the delivery step's, and its key is a contract.
      if (await handleAlertRoute(req, res, url, alertDeps)) return;
      // The Digests page's "Send them to me": the CALLER's own row, read and set (member).
      if (await handleDigestPrefRoute(req, res, url, alertDeps)) return;
      // Home's Edit tiles: the CALLER's own three metrics, read and set (member).
      if (await handleHomeTileRoute(req, res, url, alertDeps)) return;
      // #7: the bell (the caller's own items, every site they are on) and "What to send where".
      if (await handleNotificationRoute(req, res, url, boardDeps)) return;

      // Destinations: where this workspace's findings go, the one rule that
      // decides whether they do, and the plain-English log of every attempt.
      // Reads at `member`, every write at `owner`. Writes `destinations` and
      // `destination_deliveries` and nothing else — it never touches
      // `insights`, because a destination delivers a finding and does not
      // change one.
      if (await handleDestinationRoute(req, res, url, destinationDeps)) return;

      // Swaps: what this site shows which visitors, and the one press that
      // turns all of it off. Reads at `member`, every write at `owner` — a
      // swap puts words on a live homepage, so a read-only member sees every
      // one of them and changes none. Writes `swaps` and the workspace's own
      // `tracker_config`/`swaps_paused_at`, and nothing else.
      if (await handleSwapRoute(req, res, url, swapDeps)) return;
      // Settings → Pages to mask / skip in recordings (Q51): the tag's mask_paths and
      // skip_paths. Read at `member`, written at `experiments`, the swaps' right — the
      // only other write to `tracker_config`.
      if (await handleRecordingPathRoute(req, res, url, alertDeps)) return;

      // The Heatmaps page's one write: photograph THIS page on the next run.
      // Writes only `screenshots`, and only into the `requested` state that
      // migration 0117 added — it never blanks a capture that already works.
      if (await handleHeatmapRoute(req, res, url, heatmapDeps)) return;

      // Billing: the credit meter, the receipts
      // ceiling, and the published price list. The first three are OWNER,
      // including their GETs — a balance is the owner's commercial
      // relationship with us, not a number about the site. The PRICE LIST is
      // `member`, because §11.3 publishes it on the marketing site and a member
      // has to see the figure on a button they can see. The handler answers
      // false for any path that is not its own.
      if (await handleBillingRoute(req, res, url, billingDeps)) return;
      // Changing the plan on file — same deps, same owner gate, its own file so
      // neither crosses the 500-line cap. Writes nothing; the webhook does.
      if (await handleBillingChangeRoute(req, res, url, billingDeps)) return;
      // Pricing v2 V5: auto-scale on/off and its monthly limit (owner gate; moves nothing itself).
      if (await handleBillingAutoScaleRoute(req, res, url, billingDeps)) return;
      if (await handlePromoRoute(req, res, url, billingDeps)) return;
      // A cheaper tier for the period end, and "keep my plan" (spec §5.6).
      // Same deps, same owner gate; writes the note, never the plan.
      if (await handleBillingDowngradeRoute(req, res, url, billingDeps)) return;
      // Settings → Leave (pricing v2 V8): close the account, reopen it, or delete everything.
      // The billing account's own owner only; behind CVL_PRICING_V2; erases nothing itself.
      if (await handleAccountLeaveRoute(req, res, url, billingDeps)) return;
      // Usage and the budget, on request (Agent Surface S11): the same read as
      // the cvl_usage tool. Usage at `member`; the credit block only with billing.
      if (await handleUsageRoute(req, res, url, billingDeps)) return;

      // Install: the line to paste, what the site is built with, and the
      // nonce round trip. Reads at `member`, the collector probe at `owner`;
      // the handler answers false for any path that is not its own.
      if (await handleInstallRoute(req, res, url, installDeps)) return;

      // The guide lane BEFORE the owner-gated Ask routes: a stranger on the
      // marketing site asks about the product, keyed by hashed address, and
      // nothing is stored. Off unless CVL_GUIDE_ENABLED=1.
      if (await handleGuideRoute(req, res, url, guideDeps)) return;

      // Ask's turn runner (CVL-644): start, read steps, cancel. Ahead of the switched-off Ask routes on purpose —
      // start passes for a workspace on ASK_TEST_WORKSPACES while the switch is off (lib/ask-runner-routes.ts).
      if (await handleAskRunnerRoute(req, res, url, askDeps)) return;
      // CVL-667 (Ask S14): Past conversations for the pane (list, read, rename, delete), the caller's own only.
      if (await handleAskConversationRoute(req, res, url, askDeps)) return;

      // Ask — the orchestrator seat. Four routes, all two segments deep, all
      // owner-gated by the check above: this one spends money on the routed
      // model roster and writes conversation rows in the production database.
      if (await handleAskRoute(req, res, url, askDeps)) return;

      // The SEO content tab (Grow → SEO → SEO content): the crawl's pages, the
      // drafts written for them, and the draft pull request one becomes.
      if (await handleContentRoute(req, res, url, contentDeps)) return;

      // The Errors room's triage writes (Task 8): set aside/bring back, "whose code is this", owner
      // rules, merge/unmerge, the "It's live" fix marker, similar-issue suggestions. Reads at
      // `member`, every write at `tasks`. The handler answers false for any path that is not its own.
      // "Mark this device as mine" (Task 5): list at `member`, mint and revoke at `tasks`. Ahead of
      // handleErrorsRoute on purpose — its one exact path is under the same /connect/errors/ prefix.
      if (await handleDeviceMarkRoute(req, res, url, deviceMarkDeps)) return;
      // Site reviews (CVL-519 S7a): the list and this month's count, asking for one over your dates, and
      // the 60-second download link. Reading and downloading at `member`; asking for your dates at `ai_spend` (the
      // owner, or a member with "Use AI & paid scans": G7). All behind the `site_reviews` flag (404 while off).
      if (await handleReviewRoute(req, res, url, reviewDeps)) return;
      // AI at work (CVL-916): the room's switch read, GET /connect/desk at `member`. 404 while the switch is off
      // for this site (`ai_at_work`, or `ai_at_work_ws_<site id>`), which is what keeps the menu entry away.
      if (await handleDeskRoute(req, res, url, reviewDeps)) return;
      // The doors (Task 15): GET /connect/errors/issue and POST /connect/errors/brief-link, both `tasks`.
      // Exact paths, matched before a body is read, so neither consumes a sibling's request.
      if (await handleErrorBriefRoute(req, res, url, errorBriefDeps)) return;
      // "Draft a fix" (Task 16): POST /connect/errors/draft-fix, `repo_write` AND `ai_spend`, exact path.
      if (await handleErrorFixRoute(req, res, url, errorFixDeps)) return;
      if (await handleErrorsRoute(req, res, url, errorsDeps)) return;
      // The Page types room (PT8): the owner says what a page is, and takes it back. Both `tasks`.
      if (await handlePageTypeRoute(req, res, url, errorsDeps)) return;
      // CVL-750 S2: Settings → Business facts, the review page's cards (any member reads; hidden while off for the site).
      if (await handleBusinessFactsRoute(req, res, url, errorsDeps)) return;
      // PT25: the room's forms — the list (any member) and the one-click correction (`tasks`).
      if (await handleFormPurposeRoute(req, res, url, errorsDeps)) return;
      // PT26: what the site's own events mean — the list (any member) and the one-click correction (`tasks`).
      if (await handleEventMeaningRoute(req, res, url, errorsDeps)) return;
      // What counts as the site's result: the panel's read (any member; may_edit for the owner or an admin).
      if (await handleResultCountingRoute(req, res, url, errorsDeps)) return;

      // SEO-1 story 20: the SEO room's Search Console tab, read from the
      // stored capture rather than through the proxy on every view.
      if (await handleGscStoredRoute(req, res, url, brokeredDeps)) return;
      // SEO wave 4 (C): the same tab with a date range, device and country.
      if (await handleGscPerformanceRoute(req, res, url, brokeredDeps)) return;

      // The brokered Google providers (Pipedream custody): link, asset,
      // revoke, the channels reconcile-read, and the two data routes. The
      // handler answers false for any path that is not its own.
      if (await handleBrokeredRoute(req, res, url, brokeredDeps)) return;

      json(res, 404, { error: 'not_found' });
    } catch (err) {
      // D23 (§13a): the same line a human reads, plus one machine-readable
      // record. This catch is the 500 boundary of the whole service and the tag
      // cannot see anything that happens here — no page rendered, no browser.
      // Awaited: on Vercel this is a function, and a post still in flight when
      // the 500 goes out may be dropped (MVP launch S9).
      await captureAndSend(SERVICE, err, { path, method: req.method ?? null });
      console.error(`${path} failed:`, err instanceof Error ? err.message : String(err));
      // A ROUTE THAT ALREADY STARTED ANSWERING cannot be answered again. An
      // ask turn opens an SSE stream before its first query; a failure after
      // that point used to hit writeHead twice, and the uncaught throw took
      // the whole service down with it. The stream is ended instead.
      if (res.headersSent) {
        res.end();
        return;
      }
      json(res, 502, { error: 'query failed' });
    }
  });

  return server;
}

/** Real wiring: credentials file + env, pg pool to prod Supabase (the exact
 *  connection pattern apps/web/server.mjs uses), 127.0.0.1:8788. */
async function main(): Promise<void> {
  // Before anything else can fail. D23 (§13a): a service that dies says why
  // first — an uncaught throw or an unhandled rejection here is exactly the
  // "dead process" the client tag can never report.
  installProcessCapture(SERVICE);
  const env = resolveEnv();
  // DASHBOARD_DATABASE_URL (the cvl_dashboard role, 8 s statement limit) when
  // set; otherwise the postgres pooler user on the session pooler, as before.
  const connectionString = dashboardDatabaseUrl(env, '5432');
  if (!connectionString) {
    console.error('CONVERTLYFT_DB_PASSWORD not found — connect-server cannot start without the database.');
    process.exit(1);
  }
  const pool = new pg.Pool({
    connectionString,
    // TLS for Supabase; none for the loopback Postgres the CI timing harness runs against (L2).
    ssl: pgSsl(connectionString),
    connectionTimeoutMillis: 10_000,
    max: 1,
  });
  pool.on('error', (error) => console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error));
  const server = createConnectServer({ env, store: pgStore(pool) });
  const config = connectConfig(env);
  server.listen(PORT, HOST, () => {
    console.log(`connect-server on http://${HOST}:${PORT}/health`);
    // Names and booleans only — never values.
    console.log(`github app configured: ${githubAppConfigured(env)}`);
    console.log(`state secret set: ${Boolean(env.CONNECT_STATE_SECRET)}`);
    console.log(`webhook secret set: ${Boolean(env.CONVERTLYFT_GITHUB_WEBHOOK_SECRET)}`);
    console.log(`oauth client set: ${Boolean(env.CONVERTLYFT_GITHUB_CLIENT_ID && env.CONVERTLYFT_GITHUB_CLIENT_SECRET)}`);
    console.log(`environment: ${config.environment}`);
    console.log(`pipedream broker configured: ${pipedreamConfigured(env)} (pool: ${config.environment})`);
    console.log(`auth google configured: ${authProviderConfigured('google', env)}`);
    console.log(`auth github configured: ${authProviderConfigured('github', env)}`);
  });
}

/**
 * RUN-AS-MAIN, UNDER EITHER LAUNCHER.
 *
 * This service needs vite-node, not bare `node`. `packages/db/src` uses
 * extensionless relative imports throughout — 373 of them across 105 files, and
 * not one with an extension, so extensionless IS that package's convention.
 * Node's ESM resolver cannot follow them and dies on the first one it reaches
 * (`insight/store.ts` imports `./types`); esbuild follows them happily, which is
 * why the STAGING bundle has always worked and only the local service was dead.
 *
 * But the usual `import.meta.url === argv[1]` guard cannot survive the switch.
 * MEASURED, both launchers:
 *
 *   node server.ts        argv = [node.exe, .../connect-server/server.ts]
 *   vite-node server.ts   argv = [node.exe, .../vite-node/vite-node.mjs]
 *
 * vite-node does not merely move the script path to another slot — it removes it
 * from `argv` ENTIRELY. There is nothing left to compare against, so no
 * argv-based guard can work under it, in any spelling.
 *
 * The failure that hides this is the nasty kind: the guard is simply false, so
 * the process starts, prints nothing, exits 0, and binds no port. It reads as a
 * server that started fine. `apps/mcp-server` carries the same guard and the same
 * vite-node start script, so it has the same defect — recorded in
 * docs/blocking.md rather than fixed here, because 8790 is currently answering
 * and finding out what is actually serving it is its own piece of work.
 *
 * So: boot when we are the entry point OR when vite-node is the launcher, and
 * never under the test runner. `VITEST` is what keeps `createConnectServer`
 * importable — without it, every test file would open a database pool.
 */
const isEntryPoint = process.argv.some(
  (arg) => arg && import.meta.url === pathToFileURL(path.resolve(arg)).href,
);
const underViteNode = Boolean(process.argv[1]?.includes('vite-node'));

if (!process.env.VITEST && (isEntryPoint || underViteNode)) {
  main();
}
