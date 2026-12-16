// Probe every route the cutover must not break, against whichever host is
// given. Written for the 2026-08-24 convertlyft.example cutover, where the new
// vite build replaces the archived Next app and the ONLY safe evidence is a
// live request per contract — the route table alone cannot prove a rewrite
// fired or a function was bundled.
//
//   node scripts/verify-deploy.mjs https://staging.convertlyft.example
//   node scripts/verify-deploy.mjs https://convertlyft.example
//
// Exit 0 only if every REQUIRED probe passes. Prints one line per probe.
//
// The expectations are what the OLD app answers today, measured 2026-08-24
// against production, not what the new build happens to do — that is the whole
// point: a difference is a regression until someone decides otherwise.
//
// `/api/ingest` sends a browser User-Agent deliberately. The route drops bot
// traffic with a 202-and-store-nothing, so a curl-shaped probe would pass
// while the real tag failed.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_TAG, DOGFOOD_PUBLIC_KEY, DOGFOOD_TAG } from './dogfood-tag.mjs';
import { settle } from './probe-settle.mjs';

const base = (process.argv[2] || '').replace(/\/$/, '');
if (!base) {
  console.error('usage: node scripts/verify-deploy.mjs <base-url>');
  process.exit(2);
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

// KNOCKING, FOR PROTECTED PREVIEWS ONLY. Added 2026-08-24 with the promotion
// pipeline (`deploy-staging.yml`). The `convertlyft-staging` project has Vercel
// Authentication enabled for `deploymentType: "preview"`, and an unauthenticated
// request to a protected preview gets the 401 SSO page for EVERY path — so this
// script would report all 17 probes broken on a perfectly healthy deploy, which
// is worse than not probing: a check that is red for a reason nobody can act on
// is a check people learn to ignore.
//
// UNSET IS THE PRODUCTION CASE and must stay byte-identical to before: no header
// is added, nothing else in the request changes. `deploy-prod.yml` deliberately
// does not set this — production cannot be protected on this plan, so the probes
// there must arrive the way the public arrives.
const bypass = process.env.VERCEL_BYPASS_SECRET;

// `--new` marks the target as the NEW build, which makes the newOnly probes
// required. Without it they are informational, because production answered 404
// for both when this script was baselined against the archived app on
// 2026-08-24 — they are routes the rebuild ADDS, not contracts it must keep.
const expectNew = process.argv.includes('--new');

// `--skip <path>` drops one probe before anything is requested, and repeats.
// WHICH probes a target can honestly answer is the CALLER's knowledge, not this
// file's: `deploy-staging.yml` runs this twice, and its per-run preview URL cannot
// answer the sign-in probes truthfully because sign-in returns to the stable
// hostname by vendor configuration, not by anything the build does. The name is
// written in the workflow, where the reason lives, so nothing here has to know a
// path is special.
//
// EXACT PATHS, never prefixes. `--skip /api/auth/` would quietly take
// `/api/auth/hooks/before-user-created` with it — a required probe on an
// unrelated contract — and nobody would see it go.
const skipped = new Set(
  process.argv.flatMap((arg, i) => (arg === '--skip' ? [process.argv[i + 1] ?? ''] : [])),
);

/** The exact tag `build-staging.mjs --prod` injects, byte for byte. */
async function carriesDogfoodTag(res) {
  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the dogfood tag is there';
  }
  if (html.includes(DOGFOOD_TAG)) return null;
  return html.includes('data-workspace-key=')
    ? 'a tag is present but it is not the dogfood tag'
    : 'no Convertlyft tag on the page — convertlyft.example is not measuring itself';
}

/** The app shell's tag: its own workspace, never the marketing one. */
async function carriesAppTag(res) {
  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the app tag is there';
  }
  if (html.includes(APP_TAG)) return null;
  return html.includes('data-workspace-key=')
    ? 'a tag is present on /app but it is not the app workspace tag'
    : 'no Convertlyft tag on /app — the app is not measuring itself';
}

/** S11 — the address a new snippet loads, and where the redirect must land. */
const SERVE_ROUTE = '/api/public/tracker';
const KEYED_TAG = `/tracker.js?k=${DOGFOOD_PUBLIC_KEY}`;
const SERVE_TARGET = `${SERVE_ROUTE}?k=${DOGFOOD_PUBLIC_KEY}`;
/** G2 — the one-request address the Swaps room hands out (vercel.json rewrite). */
const KEYED_PATH = `/k/${DOGFOOD_PUBLIC_KEY}/tracker.js`;
const KEYED_PATH_NOTE =
  '404 = the /k/ rewrite did not fire. 307 = it became a redirect: two blocking requests before a swap, the thing\n' +
  '        G2 removes. Sentinel intact = the serve route answered but baked nothing: the dogfood workspace must carry a\n' +
  '        swap, or this probe cannot tell a baked tag from the bare one. Fallback if the rewrite cannot work: a middleware rewrite.';
const KEYED_TAG_NOTE =
  '200 = the static file answered BEFORE the redirect: no keyed tag reaches the serve route, so no Swap can reach\n' +
  '        a page, and every probe that only reads a status calls this healthy. 308 = permanent, which a browser\n' +
  '        caches for good. Stop and bring it to the owner — do NOT close this by serving /tracker.js from a function.';

/** required: a failure blocks the cutover. optional: reported, never fatal. */
const probes = [
  // `check` on both, so "200" is no longer the whole assertion — see
  // `servesTheApp`. `/app` is the sharper of the two: it answered 200 from
  // `staging/public/app/` for weeks, which is a different program entirely.
  { name: 'marketing root', path: '/', expect: [200], check: servesTheApp, required: true },
  { name: 'dashboard shell', path: '/app', expect: [200, 307], check: servesTheApp, required: true },
  { name: 'tracker artifact', path: '/tracker.js', expect: [200], required: true },
  // `/tracker.js` is only the boot shim since the bug-report sweep; it buffers
  // events and fetches THIS from the origin root. A 200 on the shim above with
  // a 404 here is a deploy where the tag loads, captures, and reports nothing —
  // and boot.ts swallows the load failure, so nothing on the page says so.
  // Required, because the shim alone is not a working tag.
  { name: 'tracker main artifact', path: '/tracker-main.js', expect: [200], required: true },
  { name: 'heatmap lane artifact', path: '/heatmap.js', expect: [200], required: true },
  // CVL-582 S11: the legacy cvl recorder is retired; its lane and its ingest route answer 404 (an archived handler
  // revived by the staging build would answer 400/401 here, so a 404 is the proof both are gone).
  { name: 'retired replay lane', path: '/replay.js', expect: [404], required: true },
  // G7: the Swaps point-and-click picker the boot loads on ?cvl_pick.
  { name: 'swap picker artifact', path: '/picker.js', expect: [200], check: isJavaScript, required: true, newOnly: true },
  // T4: the full boot the serve route reads, and the engine a lite tag's ?cvl_preview loads.
  { name: 'full boot artifact', path: '/tracker-swaps.js', expect: [200], check: isTheFullUnbakedTag, required: true, newOnly: true },
  { name: 'swap engine artifact (lite preview)', path: '/swap.js', expect: [200], check: isJavaScript, required: true, newOnly: true },

  // S11 — THE KEYED TAG ADDRESS. New snippets load `/tracker.js?k=<public key>`,
  // and only the serve route can bake a workspace's config (its Swaps) into the
  // tag. `staging/vercel.json` REDIRECTS the keyed address there, because on
  // this host a static file beats a rewrite. That a redirect beats the static
  // file too is BELIEVED, NOT MEASURED — these three are the measurement, and
  // `scripts/tests/425-tracker-key-redirect.test.ts` pins each one.
  //
  // The first is `newOnly` because the rule is one this build adds; both deploy
  // workflows pass `--new`, so it is a FAIL there, not a warning. The other two
  // are contracts production already keeps (measured 2026-09-20) and are
  // required everywhere. Our own public key is used because a real key is the
  // honest request; the route answers the unconfigured tag for any key.
  {
    name: 'keyed tag address redirects to the serve route',
    path: KEYED_TAG,
    expect: [302, 307],
    check: redirectsToServeRoute,
    note: KEYED_TAG_NOTE,
    required: true,
    newOnly: true,
  },
  { name: 'bare tag address is the static file, sentinel intact', path: '/tracker.js', expect: [200], check: isTheUnconfiguredTag, required: true },
  // T4: every gate above stays green if swap sites are silently served the lite boot (or every site
  // the full one), so the BOOT each answer carries is probed directly — by the engine's marker.
  { name: 'bare tag address is the LITE boot (no swap engine)', path: '/tracker.js', expect: [200], check: isTheLiteTag, required: true, newOnly: true },
  { name: 'a key with no swaps is served the LITE boot', path: '/k/pk_verify_deploy_none/tracker.js', expect: [200], check: isTheLiteTag, required: true, newOnly: true },
  { name: 'serve route answers the keyed address with the tag', path: SERVE_TARGET, expect: [200], check: isTheTag, required: true },
  // G2 (SPEED-SCALE-BUILD) — ONE request, 200, config baked in. `newOnly`: the
  // rule is one this build adds.
  {
    name: 'keyed path serves the baked tag in one request',
    path: KEYED_PATH,
    expect: [200],
    // T4: the dogfood workspace keeps its no-op probe swap (on a path no page has, deliberately), so
    // its keyed tag must be the FULL boot — baked AND carrying the engine.
    check: isTheFullBakedTag,
    note: KEYED_PATH_NOTE,
    required: true,
    newOnly: true,
  },

  // The dogfood tag: `build-staging.mjs --prod` puts our own tag on every
  // marketing page, and only there — so this probe exists only when the target
  // IS the apex. Staging and previews are untagged by design (see
  // `scripts/dogfood-tag.mjs`) and must not be asked.
  ...(base === 'https://convertlyft.example'
    ? [
        // settle: read again while the edges hand over to the new deployment (probe-settle.mjs).
        { name: 'dogfood tag on /', path: '/', expect: [200], check: carriesDogfoodTag, required: true, settle: true },
        { name: 'app tag on /app', path: '/app', expect: [200], check: carriesAppTag, required: true, settle: true },
      ]
    : []),

  // The live tag's four endpoints. 400 = present and validating an empty body.
  {
    name: 'tracker events ingest',
    path: '/api/ingest',
    method: 'POST',
    body: '{}',
    ua: BROWSER_UA,
    expect: [400, 401, 422],
    required: true,
  },
  {
    name: 'heatmap ingest',
    path: '/api/heatmap/ingest',
    method: 'POST',
    body: '{}',
    ua: BROWSER_UA,
    // 202 only as the bot gate's exact answer, for a runner on a listed cloud address (CVL-840).
    expect: [400, 401, 202],
    check: isTheBotGateIf202,
    required: true,
  },
  {
    name: 'retired replay ingest',
    path: '/api/replay/ingest',
    method: 'POST',
    body: '{}',
    ua: BROWSER_UA,
    expect: [404],
    required: true,
  },
  // CVL-388 (prebuilt deploys): the recording lane that carries most of the bytes, and one probe that reaches the
  // database. An unknown public key is looked up and answered 404 by the route itself (measured), so a function whose
  // DB driver did not survive a local build fails here, not in a customer's browser.
  {
    name: 'replay recording ingest',
    path: '/api/replay/rec',
    method: 'POST',
    body: '{}',
    ua: BROWSER_UA,
    expect: [400, 401],
    required: true,
  },
  { name: 'tracker-config looks up an unknown key in the database', path: '/api/public/tracker-config?k=pk_verify_deploy_unknown', expect: [404], required: true, newOnly: true },
  // A SECRET-shaped key, deliberately: this route answers CORS * to customer
  // pages, so the property worth asserting is that it refuses a full-tenant
  // credential on shape, before any query. An unknown key is a 404 here (that
  // is the route's own answer, measured), so probing with a nonsense value
  // would assert nothing about the refusal.
  { name: 'tracker-config refuses a secret-shaped key', path: '/api/public/tracker-config?k=sk_notpublic', expect: [400], required: true, newOnly: true },

  // Auth wall: uncredentialed report reads must refuse, never 200 and never 404.
  { name: 'stats wall', path: '/api/stats/summary', expect: [401], required: true, newOnly: true },
  { name: 'reports wall (archived surface)', path: '/api/reports/kpi', expect: [401], required: true },
  {
    name: 'GoTrue signup hook does not fail open',
    path: '/api/auth/hooks/before-user-created',
    method: 'POST',
    body: '{}',
    expect: [401],
    required: true,
  },
  // CVL-865: the send-email hook mails, so an unsigned call must be refused too. newOnly: this build adds it.
  { name: 'GoTrue send-email hook does not fail open', path: '/api/auth/hooks/send-email', method: 'POST', body: '{}', expect: [401], required: true, newOnly: true },

  // MCP: POST-only by contract, so GET must be 405 — a 404 means unrouted.
  { name: 'MCP endpoint (implementation path)', path: '/api/mcp', expect: [405], required: true },

  // Links already in the wild.
  { name: 'digest unsubscribe', path: '/api/digest/unsubscribe', expect: [400, 401, 405], required: false },
  { name: 'device-code flow', path: '/api/tokens/device/code', method: 'POST', body: '{}', expect: [400, 401], required: false },
  { name: 'llms.txt', path: '/llms.txt', expect: [200], required: false },

  // THE CHAT (DESIGN v2 D7/D10) — routes the rebuild ADDS, so all `newOnly`.
  // `scripts/tests/424-verify-deploy-chat-probes.test.ts` pins each one.
  { name: 'chat launcher script', path: '/chat/loader.js', expect: [200], check: isJavaScript, required: true, newOnly: true },
  // `cleanUrls` 308s every `.html` to its extensionless path (measured on the
  // apex: /app/index.html -> 308 /app), so the src the loader writes is
  // answered by a redirect and the widget itself lives at /app/widget. Both
  // are asked: the first proves the src resolves, the second proves the clean
  // path serves the WIDGET bundle and was not swallowed by the
  // `/app/:path*` -> index.html rewrite — which would put the dashboard in
  // the frame and still answer 200.
  { name: 'chat widget src resolves', path: '/app/widget.html', expect: [200, 308], check: widgetSrc, required: true, newOnly: true },
  { name: 'chat widget bundle', path: '/app/widget', expect: [200], check: servesTheWidget, required: true, newOnly: true },
  // A malformed token is refused on SHAPE by the function itself. A dropped
  // rewrite answers the static 404 page instead (the 420 test says why one
  // gets dropped), so 400 here is the proof the `/s/:token` rewrite fired.
  { name: 'share page refuses a bad token (the /s rewrite fired)', path: '/s/x', expect: [400], required: true, newOnly: true },
  // SEO-1 story 30. The report a link opens reads its crawl from a committed
  // function that refuses a malformed token on shape (400 proves it is
  // deployed; a missing one is the static 404). The link itself is a rewrite
  // to the report bundle, and a dropped or shadowed rule answers the dashboard
  // or the 404 page with a status that can still be 200 — so its body is read.
  { name: 'report data refuses a bad token (the /api/seo-report function is deployed)', path: '/api/seo-report/x', expect: [400], required: true, newOnly: true },
  { name: 'a report link opens the report bundle (the /r rewrite fired)', path: '/r/x', expect: [200], check: servesTheReport, required: true, newOnly: true },
  // SEO-1 story 31: no other site may put a client's report inside its page.
  { name: 'a report link cannot be framed by anyone', path: '/r/x', expect: [200], check: frameAncestorsNone, required: true, newOnly: true },
  { name: 'dashboard shell frames only from its own origin', path: '/app', expect: [200, 307], check: frameAncestorsSelf, required: true, newOnly: true },
  { name: 'marketing root carries no chat launcher (Ask is off) and no iframe', path: '/', expect: [200], check: carriesNoChatLoader, required: true, newOnly: true },
  /**
   * THE ONE PROBE THAT ASKS A REAL QUESTION.
   *
   * Measured 2026-08-31: the production `OPENROUTER_API_KEY` had been pasted
   * without its leading `s` on 2026-08-19, so every Ask turn and every guide
   * answer had refused with a vendor 401 for twelve days — while every probe
   * here passed. They passed because they only ever assert that our own gates
   * say 401 to a stranger, and a lane that is broken upstream looks exactly
   * like a lane that is working: 401 either way. Staging held the intact key,
   * so staging was green too.
   *
   * The guide lane is the only door that answers a stranger, so it is the only
   * one a deploy check can ask. One question, one answer read back. It costs a
   * single call against the guide's own daily allowance, and it is the
   * difference between knowing the model can be reached and hoping so.
   */
  {
    name: 'the model answers — a real guide question, not a gate',
    path: '/connect/ask/guide',
    method: 'POST',
    body: JSON.stringify({ question: 'What is Convertlyft?' }),
    expect: [200, 429, 503],
    check: theModelAnswered,
    required: true,
    newOnly: true,
  },
];

/** A script the browser will run. Vercel serves `.js` as `application/javascript`
 *  (measured on the apex for /tracker.js); an HTML 404 page wearing a 200 —
 *  or a rewrite landing on index.html — would fail here, not in a visitor's
 *  console. */
/**
 * A vendor refusal is the thing this probe exists to catch, so it is named
 * rather than tolerated: the lane answers 200 and then says, in a `refused`
 * frame, that the model could not be reached. That is what twelve days of a
 * truncated key looked like from the outside.
 *
 * 429 and 503 are honest states of our own making — the guide's allowance is
 * spent, or the lane is switched off — and neither says anything about the
 * key, so they pass without asserting an answer.
 */
async function theModelAnswered(res) {
  if (res.status !== 200) return null;
  let body;
  try {
    body = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the model answered';
  }
  if (/could not be reached|responded 401|responded 4\d\d/i.test(body)) {
    const line = body.match(/"reason":"([^"]{0,160})/)?.[1] ?? 'a refusal with no reason';
    return `the lane answered, but the model did not: «${line}» — check OPENROUTER_API_KEY on this project, then REDEPLOY (Vercel bakes env into a build)`;
  }
  if (!/event: (text|citation)/.test(body) && !/"answer":"[^"]/.test(body)) {
    return 'no answer text came back — the guide lane returned nothing a person could read';
  }
  return null;
}

/** The keyed address must leave for the serve route, on THIS origin, with the
 *  SAME key. `getAll`, because a platform that also passes the original query
 *  through may repeat `k`; every copy has to be the key that was asked for. */
function redirectsToServeRoute(res) {
  const location = res.headers.get('location');
  if (!location) return `a ${res.status} with no Location header`;
  let to;
  try {
    to = new URL(location, base);
  } catch {
    return `Location is not a URL: «${location}»`;
  }
  if (to.origin !== new URL(base).origin) return `redirected off this origin, to ${to.origin}`;
  if (to.pathname !== SERVE_ROUTE) return `redirected to «${to.pathname}», not to ${SERVE_ROUTE}`;
  const keys = to.searchParams.getAll('k');
  if (keys.length === 0) return 'the redirect dropped k — the serve route would answer the unconfigured tag';
  return keys.every((k) => k === DOGFOOD_PUBLIC_KEY)
    ? null
    : `the redirect carries k=«${keys.join(',')}», not the key that was asked for`;
}

/** The boot artifact, as a script a browser will run. `data-workspace-key` is
 *  the selector boot.ts finds its own element by, so it is in every build of
 *  the tag, configured or not — and in no 404 page. */
async function isTheTag(res) {
  const type = isJavaScript(res);
  if (type) return type;
  const body = await res.text().catch(() => '');
  return body.includes('data-workspace-key')
    ? null
    : 'JavaScript answered, but it is not the tag — no data-workspace-key in the body';
}

/** …and UNCONFIGURED: the sentinel is still there, so nothing templated it. A
 *  bare /tracker.js without it is a static path that started going through a
 *  function, which is the change S11 promised not to make. */
async function isTheUnconfiguredTag(res) {
  const notTheTag = await isTheTag(res.clone());
  if (notTheTag) return notTheTag;
  const body = await res.text().catch(() => '');
  return body.includes('__CVL_CONFIG__')
    ? null
    : 'the __CVL_CONFIG__ sentinel is gone — a bare /tracker.js is being templated';
}

/** G2: the tag, with the workspace's config templated in — the sentinel gone. */
async function isTheBakedTag(res) {
  const notTheTag = await isTheTag(res.clone());
  if (notTheTag) return notTheTag;
  const body = await res.text().catch(() => '');
  return body.includes('__CVL_CONFIG__')
    ? 'the tag answered but nothing was baked in — the __CVL_CONFIG__ sentinel is still there'
    : null;
}

/** T4: the swap engine's hide-style id — in the full boot (tracker-swaps.js), never in the lite one. */
const FULL_BOOT_MARKER = 'cvl-swap-hide';

async function isTheFullBakedTag(res) {
  const baked = await isTheBakedTag(res.clone());
  if (baked) return baked;
  const body = await res.text().catch(() => '');
  return body.includes(FULL_BOOT_MARKER)
    ? null
    : 'the keyed tag is the LITE boot — a workspace with swaps would run none of them';
}

async function isTheFullUnbakedTag(res) {
  const unconfigured = await isTheUnconfiguredTag(res.clone());
  if (unconfigured) return unconfigured;
  const body = await res.text().catch(() => '');
  return body.includes(FULL_BOOT_MARKER) ? null : 'tracker-swaps.js carries no swap engine';
}

async function isTheLiteTag(res) {
  const notTheTag = await isTheTag(res.clone());
  if (notTheTag) return notTheTag;
  const body = await res.text().catch(() => '');
  return body.includes(FULL_BOOT_MARKER)
    ? 'this answer carries the swap engine — it should be the lite boot'
    : null;
}

/**
 * CVL-840: `staging/api/heatmap/ingest.mjs` answers a bot user agent or a listed cloud address
 * (packages/db/src/datacenter-ip.ts) with 202 {"ok":true} BEFORE it reads the body, and the GitHub-hosted
 * runner the deploy job uses sometimes leaves from one (AS14618 Amazon, run 42439842430, 8 Nov 2026).
 * That exact body proves the function is routed and its runtime loaded, not that it validates a body.
 * Every other 202 the route sends carries more keys (`stored`, `malformed`, ...): the empty body was taken.
 */
async function isTheBotGateIf202(res) {
  if (res.status !== 202) return null;
  let body;
  try {
    body = JSON.parse(await res.text());
  } catch {
    return 'a 202 whose body is not JSON is not the bot gate';
  }
  const gate = body !== null && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && body.ok === true;
  return gate ? null : 'a 202 that is not exactly {"ok":true} (the bot gate) means the route accepted the empty body';
}

function isJavaScript(res) {
  const type = res.headers.get('content-type') ?? '';
  return /javascript/i.test(type) ? null : `content-type is «${type || '(absent)'}», not JavaScript`;
}

/** 200 is the page; 308 must land on the clean path the page is served from. */
function widgetSrc(res) {
  if (res.status === 200) return null;
  const location = res.headers.get('location') ?? '';
  let path;
  try {
    path = new URL(location, base).pathname;
  } catch {
    return `Location is not a URL: «${location}»`;
  }
  return path === '/app/widget' ? null : `redirected to «${location}», not to /app/widget`;
}

/** The widget's own asset graph — `assets/widget-<hash>.js`, named after the
 *  vite entry key. The dashboard's chunk is `main-`/`index-`; finding THAT here
 *  is the rewrite-swallowed case and is named as such. */
async function servesTheWidget(res) {
  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the widget answered';
  }
  if (html.includes('/app/assets/widget-')) return null;
  return html.includes('/app/assets/main-') || html.includes('/app/assets/index-')
    ? 'the DASHBOARD bundle answered — the /app/:path* rewrite swallowed /app/widget'
    : 'no widget asset graph in the body';
}

/** The report page's own asset graph, `assets/report-<hash>.js`, named after
 *  its vite entry key (SEO-1 story 30), as servesTheWidget reads the widget's. */
async function servesTheReport(res) {
  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the report page answered';
  }
  if (html.includes('/app/assets/report-')) return null;
  return html.includes('/app/assets/main-') || html.includes('/app/assets/index-')
    ? 'the DASHBOARD bundle answered /r/: the rewrite to /app/report did not fire'
    : 'no report asset graph in the body';
}

/** `staging/vercel.json` sets it for `/app/:path*` with no `missing` clause
 *  (423 test). Absent means the rule was dropped or scoped away from this host
 *  — the widget iframe on the marketing pages then either fails to load or,
 *  worse, the dashboard frames from anywhere. */
function frameAncestorsSelf(res) {
  const csp = res.headers.get('content-security-policy') ?? '';
  if (csp.includes("frame-ancestors 'self'")) return null;
  return `content-security-policy is «${csp || '(absent)'}» — needs frame-ancestors 'self'`;
}

/** `staging/vercel.json` sets it on `/r/:token` (SEO-1 story 31; the 426 test
 *  pins the rule). Absent, a client's report can be framed by any site. A
 *  `'self'` beside it would let our own pages frame it, which nothing needs. */
function frameAncestorsNone(res) {
  const csp = res.headers.get('content-security-policy') ?? '';
  if (csp.includes("frame-ancestors 'none'") && !csp.includes("frame-ancestors 'self'")) return null;
  return `content-security-policy is «${csp || '(absent)'}» — needs frame-ancestors 'none'`;
}

/** Ask is switched off (owner decision, 2026-09-28), and the launcher opens
 *  Ask's widget, so no marketing page may carry it. The widget iframe was never
 *  allowed in the HTML at load either (D10). Turning Ask back on is putting the
 *  tag back on the pages AND flipping this check to require it. */
async function carriesNoChatLoader(res) {
  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves the launcher is gone';
  }
  if (html.includes('/chat/loader.js')) return 'the page still loads /chat/loader.js — Ask is switched off, so the chat launcher must not ship';
  if (/<iframe[^>]*\ssrc=["']\/app\//i.test(html)) {
    return 'an <iframe src="/app/…"> is in the marketing HTML — the widget must be created on first click, not at load';
  }
  return null;
}

/**
 * EVERY `/connect/**` PATH THE DASHBOARD CALLS — DERIVED FROM SOURCE, NOT LISTED.
 *
 * WHY THIS BLOCK EXISTS. On 2026-08-24 `/connect/insights/mark`,
 * `/connect/board/status`, `/connect/github/install` and eleven other
 * TWO-segment connect paths answered 404 in production for real owners: the
 * Vercel wrapper reached exactly ONE path segment. Fixed by 6ae8538, and
 * measured on production once it was live — all fourteen answer 401. Until
 * then this script never touched `/connect` at all (`grep -c connect` -> 0),
 * so nothing in the deploy pipeline could have caught the outage and nothing
 * could have caught it coming back. A card whose data call 404s simply does
 * not render, so the site looked fine while four connections were gone.
 *
 * DERIVED with the same scan `scripts/tests/420-vercel-rewrite-destinations.test.ts`
 * uses, deliberately: a lane that adds `/connect/x/y` next month gets probed
 * automatically instead of discovering the 404 on a customer's Connections
 * page. A `${...}` inside the path is a whole SEGMENT, not a truncation point —
 * reading `/connect/${provider}/link` as `/connect/` would drop exactly the
 * three Google-channel paths whose disappearance is what the owner reported.
 * An interpolated segment is probed as a literal `x`: what is being asked is
 * which FILE serves this shape, not which provider value.
 */
const SEGMENT = String.raw`(?:\$\{[^}]*\}|[A-Za-z0-9_-])+`;
const CONNECT_CALL = new RegExp(`/connect/${SEGMENT}(?:/${SEGMENT})*`, 'g');
const WEB_SRC = fileURLToPath(new URL('../apps/web/src', import.meta.url));

/**
 * `/connect/local-token` is EXCLUDED and must stay excluded. The wrapper
 * (`staging/api/connect/[provider].mjs`, first statement of the handler)
 * answers it 404 UNCONDITIONALLY — it is a loopback-only convenience that is
 * never delegated here. Probing it for existence would go red on correct
 * behaviour, and a probe that is red for a reason nobody can act on is worse
 * than no probe.
 */
const NEVER_SERVED = new Set(['/connect/local-token']);

function connectCallShapes() {
  const found = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) continue;
      for (const m of readFileSync(full, 'utf8').matchAll(CONNECT_CALL)) {
        found.add(
          m[0]
            .split('/')
            .map((seg) => (seg.includes('${') ? 'x' : seg))
            .join('/'),
        );
      }
    }
  };
  walk(WEB_SRC);
  return [...found].filter((p) => !NEVER_SERVED.has(p)).sort();
}

/**
 * THE ASSERTION IS "THE ROUTE EXISTS", NOT "THE ROUTE ANSWERS 200".
 *
 * 401 (no session) and 403 (session, wrong workspace) are PASSES: both are the
 * gate refusing an uncredentialed caller, and both prove a handler was reached.
 *
 * 404 IS THE FAILURE THIS PROBE WAS WRITTEN FOR. It is what the outage looked
 * like: the rewrite never landed on a wrapper, so the platform served its own
 * 404 and no code ran.
 *
 * 200 IS ALSO A FAILURE, and this is the one a future reader is most likely to
 * "fix" the wrong way. These are the dashboard's own data and write routes; an
 * uncredentialed 200 means the session gate is gone, which is worse than the
 * outage. DO NOT widen this to include 200.
 */
const CONNECT_EXPECT = [401, 403];
const CONNECT_NOTE =
  '404 = UNROUTED (the 2026-08-24 outage); 200 = the session gate is gone. Neither is a pass — do not expect 200 here';

/**
 * THE ONE CONNECT ROUTE WITH NO GATE TO ANSWER 401 FROM.
 *
 * `GET /connect/team/invite` is the accept card, read before the person has an
 * account, so the wrapper mounts it without a session (TEAM-INVITES Q32). With
 * no token the handler answers 404 `{"error":"no_such_invite"}` — and the
 * derived probe below read that as UNROUTED and failed the staging deploy of
 * b86a1f4 (2026-09-19). The status cannot tell the two 404s apart; the body
 * can, because the platform's own 404 never carries the handler's error code.
 * A 401 here is a FAILURE: a session wall in front of this route locks every
 * invitee out.
 */
const INVITE_CARD = '/connect/team/invite';

/**
 * THE WRITER'S ACCEPT CARD (CVL-388 S28-b), THE SAME SHAPE WITH TWO CODES.
 *
 * `GET /connect/brief-access/invite` is exempt from the session door
 * (staging/api/connect/[provider].mjs), so it never answers 401. The handler
 * (brief-access-routes.ts) answers 404 `{"error":"not_found"}` while
 * CVL_WRITER_INVITES is off, and 404 `{"error":"no_such_invite"}` for a dead
 * token once it is on. Probed as a derived 401 route, it failed every prod
 * deploy from 640fc3a98 on (2026-11-01). A 401 here is a FAILURE, as above.
 */
const BRIEF_INVITE_CARD = '/connect/brief-access/invite';

/** The 404's JSON `error` is one of the handler's own codes; the platform's 404 never carries one. */
const answeredByHandler = (...codes) => async (res) => {
  const text = await res.text().catch(() => '');
  let error;
  try {
    error = JSON.parse(text)?.error;
  } catch {
    error = undefined;
  }
  return codes.includes(error)
    ? null
    : `a 404 without the handler's own error code (${codes.join(' or ')}) is the platform's — the route is UNROUTED`;
};

const connectShapes = connectCallShapes().filter((p) => p !== INVITE_CARD && p !== BRIEF_INVITE_CARD);
if (connectShapes.length < 10) {
  // A scan that finds nothing would make every probe below vacuous, and the
  // script would report a clean deploy while covering none of it.
  console.error(
    `refusing to run: derived only ${connectShapes.length} /connect paths from apps/web/src.\n` +
      'This script probes what the dashboard actually calls, so a short list means the scan\n' +
      'found nothing — not that the surface shrank. Run it from a full checkout.',
  );
  process.exit(2);
}

// GET ONLY, NEVER POST. Several of these are write routes (`/connect/insights/mark`,
// `/connect/github/push`, `/connect/heatmap/request`) and this script runs against
// PRODUCTION. The method is written out rather than defaulted so that stays visible.
for (const path of connectShapes) {
  probes.push({
    name: `connect route exists: ${path}`,
    path,
    method: 'GET',
    expect: CONNECT_EXPECT,
    note: CONNECT_NOTE,
    // Required unconditionally, not `newOnly`: production answers 401 on every
    // one of these TODAY, so they are contracts a deploy must KEEP. `newOnly`
    // is for routes the rebuild ADDS, which these no longer are.
    required: true,
  });
}

probes.push({
  name: 'invite accept card is reached without a session',
  path: INVITE_CARD,
  method: 'GET',
  expect: [404],
  check: answeredByHandler('no_such_invite'),
  required: true,
});

probes.push({
  name: 'writer invite card is reached without a session',
  path: BRIEF_INVITE_CARD,
  method: 'GET',
  expect: [404],
  check: answeredByHandler('not_found', 'no_such_invite'),
  required: true,
});

// NEGATIVE CONTROL. Without it the block above passes vacuously the day
// something starts answering 401 for everything under `/connect` — a blanket
// auth wall in front of an unrouted surface looks identical to a healthy one.
//
// IT MOVED ONE SEGMENT DEEPER ON 2026-08-29, and the reason is worth keeping.
// It probed THREE segments on the premise that three was "deeper than anything
// the dashboard or the connect-server serves". That premise was already false:
// `destination-routes.ts` serves `/connect/destinations/slack/{start,channels}`
// and `stripe-routes.ts` serves `/connect/billing/stripe/webhook`, all three
// segments — they simply 404'd at the platform because no wrapper matched that
// depth, so the control passed by measuring a routing hole rather than an
// absence of routes. The hole is now closed by
// `connect/[provider]/[action]/[sub].mjs`, which is what made the control fail
// and what makes FOUR the honest depth: nothing in the connect-server has four
// segments, and no wrapper matches them.
probes.push({
  name: 'NEGATIVE CONTROL — an unserved deeper connect path must still 404',
  path: '/connect/no-such-provider/no-such-action/no-such-depth/no-such-leaf',
  method: 'GET',
  expect: [404],
  note: 'if this is 401 the connect probes above prove nothing — something is answering all of /connect',
  required: true,
});

/**
 * SIGN-IN. THE ONE SURFACE A GREEN DEPLOY COULD STILL HAVE KILLED.
 *
 * On 2026-08-25 a staging deploy reported green while `/api/auth/google/start`
 * and `/api/auth/github/start` both answered
 * `503 {"error":"... sign-in is not configured"}`. Every environment variable
 * on the `convertlyft-staging` project was scoped to `production`, and every
 * staging deploy is a `preview`, so `oauthEnv()` and `appUrl()` read empty on
 * the deployment that was actually serving. Nobody could sign in, and this
 * script — which probed sixteen paths plus the whole `/connect` surface —
 * never touched either route.
 *
 * THE ASSERTION DOES NOT STOP AT THE STATUS CODE, AND MUST NOT BE REDUCED TO
 * ONE. Three separate things are checked, because each has been observed
 * failing on its own:
 *
 *   302        — 503 is the outage above. 200 is ALSO a failure: it means the
 *                start route rendered something instead of redirecting.
 *   GoTrue     — the Location must be Supabase's `/auth/v1/authorize`.
 *                Measured 2026-08-25: an unauthenticated GET of
 *                https://staging.convertlyft.example/api/auth/google/start answers
 *                `302 https://vercel.com/sso-api?...` — Vercel's own SSO wall.
 *                A status-only probe reads that as healthy sign-in.
 *   redirect_to— must be absolute and on the SAME ORIGIN this probe was given.
 *                This is the one a 302 hides completely: a staging deploy
 *                carrying the PRODUCTION `CONVERTLYFT_APP_URL` answers a
 *                perfect-looking 302 and bounces every owner into the other
 *                environment. An absent or RELATIVE `redirect_to` is the
 *                failure `staging/api/_lib/oauth.mjs` warns about in its own
 *                comment — it resolves against a per-run host GoTrue has never
 *                heard of and strands the owner on `bad_state`.
 *
 * THE ORIGIN IS DERIVED FROM `base`, never written down. That is what makes
 * one probe correct for staging and production at once, and what stops the
 * next hostname change from turning this into a lie nobody notices.
 *
 * REQUIRED UNCONDITIONALLY, not `newOnly`: measured 2026-08-25, production
 * answers 302 with a same-origin `redirect_to` on BOTH paths today. These are
 * contracts a deploy must KEEP, like the `/connect` block above.
 *
 * THE REDIRECT IS NEVER FOLLOWED. `redirect: 'manual'` below is what makes
 * that true, and it must stay: following it would send a request to
 * accounts.google.com / github.com from a CI runner on every deploy.
 */
const AUTH_START_PROVIDERS = ['google', 'github'];

/**
 * Printed on failure, and it names the two causes rather than the symptom,
 * because whoever reads this red did not write it and is not reading it at a
 * good hour.
 */
const AUTH_START_NOTE =
  '503 = the sign-in env vars are not scoped to THIS deployment target — the 2026-08-25 outage was every\n' +
  '        var scoped to `production` while every staging deploy is a `preview`. Check the scope, not the value.\n' +
  '        A cross-origin redirect_to = CONVERTLYFT_APP_URL names the WRONG environment, so this deploy sends\n' +
  '        people to sign in somewhere else. 200 = the route rendered instead of redirecting. None is a pass —\n' +
  '        do not close this by widening expect.';

/**
 * Query parameters that must not reach a CI log. `redirect_to` is deliberately
 * NOT here: it is the thing being asserted, and a failure that hides it is
 * unactionable.
 */
const SECRET_PARAMS = ['client_id', 'client_secret', 'code', 'code_challenge', 'code_verifier', 'nonce', 'state'];

function redactUrl(raw) {
  try {
    const u = new URL(raw);
    for (const k of SECRET_PARAMS) if (u.searchParams.has(k)) u.searchParams.set(k, 'REDACTED');
    return u.toString();
  } catch {
    return '<unparseable Location>';
  }
}

/** The origin every sign-in must return to: whichever one we are probing. */
const baseOrigin = new URL(base).origin;

/** null when the redirect is right; otherwise the reason, ready to print. */
/**
 * WHICH APPLICATION ANSWERED — the assertion this file spent its whole life
 * without.
 *
 * Nineteen probes here assert STATUS CODES. Not one of them asserted what was
 * behind the status, and on 2026-08-28 that was measured rather than theorised:
 * `staging.convertlyft.example` answered `200` on `/`, `/app`, `/pricing` and
 * `/how-it-works` from `staging/public`'s 36 hand-written HTML files — the
 * pre-rebuild marketing site — while `apps/web-w7` had been merged to master
 * and deployed by CI. Every probe passed. The verifier was equally satisfied by
 * either site, and the difference was found by a human opening the page.
 *
 *     GET /  ->  200                            passes against ANY site
 *     GET /  ->  200 AND the body is our build  passes against the one we built
 *
 * THE MARKER IS BUILD-EMITTED, NEVER COPY. A `<title>` or a headline would make
 * this fail the first time anyone edited the marketing text, which is how an
 * assertion gets deleted instead of fixed.
 *
 * WHICH APPLICATION IS "OURS" CHANGED ON 2026-08-29, and the assertion changed
 * with it rather than being dropped. This was written when staging was meant to
 * serve `apps/web-w7`, so `/_next/` was the marker and the STATIC build was the
 * impostor it was catching. The owner archived W7 that day: `staging/` is what
 * production serves and what staging now serves too, so the same probe pointed
 * the same way would fail on every correct deploy — the fastest way to have a
 * real assertion deleted for being noisy.
 *
 * So it asserts the same PROPERTY against the build that now ships:
 *
 *   /app  ->  `/app/assets/index-<hash>.js`, the Vite build's own asset graph.
 *             Emitted by the bundler, hashed per build, impossible by accident —
 *             exactly what `/_next/` was.
 *   /     ->  the marketing HTML is hand-written and has no bundler to leave a
 *             fingerprint, so the marker is the one thing the BUILD puts there:
 *             a link to `/app/`, which `build-staging.mjs` assembles and which
 *             the pre-rebuild site did not have.
 *
 * `/_next/` is still accepted. If a Next app is ever deployed here again this
 * function should recognise it rather than call it an impostor.
 */
async function servesTheApp(res) {
  // A REDIRECT IS ITSELF THE PROOF, and it is the stronger of the two. `/app`
  // sends a signed-out visitor to `/signin`, which only this application does —
  // the site it replaced answered that path `200` from a static directory. A
  // redirect carries no body to look for `_next/` in, so this branch is not a
  // concession; it is the assertion.
  if (res.status === 307 || res.status === 308 || res.status === 302) {
    const location = res.headers.get('location') ?? '';
    if (location.includes('/signin')) return null;
    return `redirected to «${location || '(no Location)'}», not to the sign-in gate`;
  }

  let html;
  try {
    html = await res.text();
  } catch {
    return 'the body could not be read, so nothing proves which application answered';
  }
  // Any one of the build fingerprints is proof enough; all of them are
  // emitted by a build step and none of them is editable copy. `main-` joined
  // `index-` on 2026-08-30: the vite config gained a second entry for the chat
  // widget (`input: { main: 'index.html', widget: 'widget.html' }`), and
  // rollup names the dashboard chunk after that key.
  if (html.includes('/_next/')) return null;
  if (html.includes('/app/assets/index-') || html.includes('/app/assets/main-')) return null;
  // C9 (SPEED-SCALE-BUILD): the marketing pages now link to `/app`, the final URL
  // (`/app/` is a 308 to it); the old form is still accepted.
  // CVL-398: Sign in is now a GET form to /app (a link to the noindex /app was a crawl finding on every page).
  if (html.includes('href="/app"') || html.includes('href="/app/"') || html.includes("href='/app/'") || html.includes('action="/app"')) return null;
  const title = /<title[^>]*>([^<]{0,80})/i.exec(html)?.[1]?.trim();
  return (
    'this is not a build this pipeline produced — the body carries no asset graph ' +
    '(/_next/, /app/assets/index-) and no link to /app/' +
    (title ? `; it answered with «${title}»` : '') +
    '. A status-only probe reads this as healthy.'
  );
}

function authStartRedirect(res) {
  const location = res.headers.get('location');
  if (!location) return 'a 302 with no Location header';

  let authorize;
  try {
    authorize = new URL(location, base);
  } catch {
    return 'Location is not a URL';
  }
  if (!authorize.pathname.endsWith('/auth/v1/authorize')) {
    return `Location is not GoTrue's authorize endpoint: ${redactUrl(authorize.href)}`;
  }

  const redirectTo = authorize.searchParams.get('redirect_to');
  if (!redirectTo) return `authorize URL carries no redirect_to: ${redactUrl(authorize.href)}`;

  let back;
  try {
    // Absolute only. A relative value here is the `bad_state` failure.
    back = new URL(redirectTo);
  } catch {
    return `redirect_to is relative, not absolute: ${redirectTo}`;
  }
  if (back.origin !== baseOrigin) {
    return `redirect_to returns to ${back.origin}, not ${baseOrigin} — this deploy hands sign-in to another environment`;
  }
  return null;
}

for (const provider of AUTH_START_PROVIDERS) {
  probes.push({
    name: `${provider} sign-in starts at GoTrue and returns here`,
    path: `/api/auth/${provider}/start`,
    method: 'GET',
    expect: [302],
    check: authStartRedirect,
    note: AUTH_START_NOTE,
    required: true,
  });
}

async function probe(p) {
  const url = base + p.path;
  const init = {
    method: p.method || 'GET',
    headers: {
      'content-type': 'application/json',
      ...(p.ua ? { 'user-agent': p.ua } : {}),
      ...(bypass ? { 'x-vercel-protection-bypass': bypass } : {}),
    },
    redirect: 'manual',
  };
  if (p.body) init.body = p.body;
  try {
    const res = await fetch(url, init);
    const statusOk = p.expect.includes(res.status);
    // A `check` runs only once the status is right. A 503's headers say
    // nothing, and a second line complaining about a missing Location would
    // bury the status that is the actual finding.
    // AWAITED, so a check may read the BODY and not just the headers. That is
    // what `servesTheApp` needs, and the reason it exists: every probe in this
    // file asserted a status code and none asserted which APPLICATION answered,
    // which is how staging deployed green for weeks while serving the
    // pre-rebuild static site (docs/BUILD-PROGRESS.md, 2026-08-28).
    const detail = statusOk && p.check ? await p.check(res) : null;
    return { ...p, got: res.status, statusOk, detail, ok: statusOk && !detail };
  } catch (error) {
    return { ...p, got: `ERR ${error?.cause?.code || error.message}`, statusOk: false, detail: null, ok: false };
  }
}

const results = [];
// `--signed-in-only` (with --signed-in): skip the anonymous probes, for a local run or a test against a fake host.
const signedInOnly = process.argv.includes('--signed-in-only');
if (signedInOnly) console.log('skip  the anonymous probes (--signed-in-only)');
for (const p of signedInOnly ? [] : probes) {
  if (skipped.has(p.path)) {
    // Printed rather than silently dropped, and left out of `results`: the log has
    // to show what was NOT asked, and the summary must count only what ran.
    console.log(`skip  ${'-'.padEnd(6)} ${(p.method || 'GET').padEnd(5)} ${p.path.padEnd(42)} ${p.name}`);
    continue;
  }
  results.push(p.settle ? await settle(() => probe(p)) : await probe(p));
}

let failedRequired = 0;
for (const r of results) {
  const mark = r.ok ? 'PASS' : r.required && (!r.newOnly || expectNew) ? 'FAIL' : 'warn';
  const required = r.required && (!r.newOnly || expectNew);
  if (!r.ok && required) failedRequired += 1;
  console.log(
    `${mark}  ${String(r.got).padEnd(6)} ${(r.method || 'GET').padEnd(5)} ${r.path.padEnd(42)} ${r.name}` +
      // The status is only worth restating when the status is what was wrong.
      // A probe whose status was fine and whose `check` refused it prints the
      // reason instead — `(expected 302)` next to a 302 reads as a bug in the
      // probe rather than a finding about the deploy.
      (r.ok ? '' : r.statusOk ? `  (${r.detail})` : `  (expected ${r.expect.join('|')})`) +
      // The note only prints on a failure, where the wrong reading is expensive:
      // it says what the status MEANS, so nobody closes the red by widening
      // `expect`.
      (r.ok || !r.note ? '' : `\n        ${r.note}`),
  );
}

// CVL-480 item 2 (owner grill Q9): `--signed-in` also reads every stats route and every SEO room read as a signed-in
// account (scripts/signed-in-sweep.mjs). The account and the deploy's own auth project come from the environment:
//   CVL_SWEEP_SUPABASE_URL, CVL_SWEEP_ANON_KEY, CVL_SWEEP_EMAIL, CVL_SWEEP_PASSWORD, and CVL_SWEEP_BYPASS when the
//   deploy is behind Vercel protection. A signed-in 5xx is a required failure; a missing variable is too. Run before the summary, so its line counts them.
if (process.argv.includes('--signed-in')) {
  failedRequired += await (await import('./signed-in-sweep.mjs')).runFromRepo({ base });
}
console.log('');
console.log(`${base} — ${results.filter((r) => r.ok).length}/${results.length} probes as expected, ${failedRequired} required failures`);
// exitCode, not exit(): stdout to a pipe is asynchronous on Linux, and exit() mid-write cut the
// summary line off a long run (CI, release batch 15: "printed no summary line").
process.exitCode = failedRequired > 0 ? 1 : 0;
