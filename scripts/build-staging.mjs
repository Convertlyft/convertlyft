// Assemble staging/public — the one origin staging.convertlyft.example serves:
// marketing pages at /, the gated app bundle at /app/. Idempotent: every run
// starts from a clean staging/public. Node only (Windows-safe), no bash-isms.
//
//   node scripts/build-staging.mjs        (from anywhere)
//
// Steps: (a) clean staging/public  (b) copy `Home Page/site/*` minus serve.mjs
// (c) staging robots.txt = Disallow all  (d) vite build --base=/app/ with
// VITE_AUTH_GATE=1 VITE_CONNECT_BASE='' VITE_MCP_BASE='' -> staging/public/app/  (d1) the four
// tag artifacts at the origin ROOT, which is the only place the tag looks for
// them  (d2) vendor the API delegates  (d3) vendor the archived Next API
// surface for the compat router  (e) manifest.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { APP_PUBLIC_KEY, injectDogfoodTag } from './dogfood-tag.mjs';
import { mergeStylesheets } from './css-merge.mjs';
import { createRequire } from 'node:module';
import { generate as generateLlmsTxt, homeHasTrial, llmsPricing } from './build-llms.mjs';
import { fillPlatformStats, fillStatLine, readPlatformStats } from './platform-stats-line.mjs';
import { addLastmod, pageLastmod } from './sitemap-lastmod.mjs';
import { DEMO_BACK_JS, demoHead } from './demo-head.mjs';
import { buildPublicTools } from './build-public-tools.mjs';
import { renderAffiliatesPage } from './affiliates-page.mjs';
import { renderResearchPage, SNAPSHOT_FILE } from './research-page.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adminBuildPlan, reportAssetsFromManifest } from '../apps/web/report-host.mjs';
import { listApiRoutes } from '../packages/db/src/api-routes.mjs';
import {
  ARCHIVE_API, MANIFEST, QUARANTINE, STAGING_API,
  archiveRouteFiles, archiveRoutes, cleanGenerated, generatedSource, gitignoreSource, nativeRouteFiles, planGeneration,
} from './archive-routes.mjs';
import { readChangelogDir } from '../.archive/web/lib/changelog-dir.mjs';
import { stampApiVersion } from './api-version-header.mjs';
import { WEB_EXTERNAL, bundleOptions, stubs, webEntries } from './staging-bundle.mjs';

const repo = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const site = path.join(repo, 'Home Page', 'site');
const webDir = path.join(repo, 'apps', 'web');
const dist = path.join(webDir, 'dist');
const pub = path.join(repo, 'staging', 'public');

function fail(message) {
  console.error(`build-staging: ${message}`);
  process.exit(1);
}

if (!existsSync(site)) fail(`marketing source missing: ${site}`);

// (a) clean — a rerun never inherits a stale file.
rmSync(pub, { recursive: true, force: true });
mkdirSync(pub, { recursive: true });

// (b) marketing pages, minus the local dev server (never deployable).
let marketingFiles = 0;
for (const entry of readdirSync(site)) {
  if (entry === 'serve.mjs') continue;
  cpSync(path.join(site, entry), path.join(pub, entry), { recursive: true });
  marketingFiles += 1;
}

// (b1) CVL-849: each page's run of render-blocking stylesheets becomes one file (scripts/css-merge.mjs says why).
// Every build, so staging serves what production does. The sheets themselves stay, for any page left unmerged.
const htmlUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? htmlUnder(path.join(dir, e.name)) : e.name.endsWith('.html') ? [path.join(dir, e.name)] : []);
const readSheet = (name) => readFileSync(path.join(pub, name), 'utf8');
for (const file of htmlUnder(pub)) {
  const merged = mergeStylesheets(readFileSync(file, 'utf8'), readSheet);
  if (!merged.sheets.size) continue;
  for (const [name, css] of merged.sheets) writeFileSync(path.join(pub, name), css);
  writeFileSync(file, merged.html);
}
if ((readFileSync(path.join(pub, 'seo-audit.html'), 'utf8').match(/rel="stylesheet"/g) ?? []).length !== 1) {
  fail('CVL-849: /seo-audit should load one merged stylesheet');
}

// (c) robots — one of the TWO things `--prod` changes (the other is (c1), the
// dogfood tag).
//
// Staging keeps every crawler out. Production must not: this same assembled
// directory is what serves convertlyft.example from 2026-08-24, and shipping the
// staging variant there would de-index the marketing site. The prod file is
// the real one that already ships in `Home Page/site` (it says so in its own
// first line, `# prod variant; staging build replaces`), so production is the
// case where this step does nothing at all.
//
// A flag rather than two scripts, because everything else about the two
// deploys is identical and a second script is a second thing to drift. The
// noindex HEADER is the other half and lives in `staging/vercel.json`, scoped
// with `missing: host convertlyft.example` so it covers staging, previews and raw
// deployment URLs while leaving the apex indexable.
const isProd = process.argv.includes('--prod');
if (!isProd) writeFileSync(path.join(pub, 'robots.txt'), 'User-agent: *\nDisallow: /\n');

// (c1) the dogfood tag — PROD ONLY. Every top-level marketing page gets the
// Convertlyft tag for our own workspace (`scripts/dogfood-tag.mjs` says why the
// key is here and why staging stays untagged). `/app/*` is not touched: the
// dashboard is not a page we measure like a customer's site.
let taggedPages = 0;
if (isProd) {
  // CVL-466, CVL-593, GRW-31, CVL-890: the pages under /blog/, /affiliates/, /research/ and /ga4-terms/ are marketing
  // pages too (the chrome sync's SUBDIRS; the build does not import that dev-time script).
  const marketing = [...readdirSync(pub), ...['blog', 'affiliates', 'research', 'ga4-terms'].flatMap((d) => (existsSync(path.join(pub, d)) ? readdirSync(path.join(pub, d)).map((f) => path.join(d, f)) : []))];
  for (const f of marketing) {
    if (!f.endsWith('.html')) continue;
    const file = path.join(pub, f);
    writeFileSync(file, injectDogfoodTag(readFileSync(file, 'utf8')));
    taggedPages += 1;
  }
  if (taggedPages === 0) fail('--prod tagged no marketing page');
}

// (c1b) CVL-787 VS5: the home hero's platform figures, from production's endpoint (PROD ONLY). Any other build, and a
// failed read, ships the line with the two listings alone (scripts/platform-stats-line.mjs).
const platformStats = isProd ? await readPlatformStats() : null;
const homePage = path.join(pub, 'index.html');
writeFileSync(homePage, fillPlatformStats(readFileSync(homePage, 'utf8'), platformStats));
const auditPage = path.join(pub, 'seo-audit.html');
writeFileSync(auditPage, fillStatLine(readFileSync(auditPage, 'utf8'), platformStats));

// (c1c) GRW-31: /research/platform-seo-benchmark, rendered from its snapshot (scripts/research-page.mjs). A snapshot it
// cannot render fails the build; nothing is read from a database when the page is served.
const researchPage = path.join(pub, 'research', 'platform-seo-benchmark.html');
writeFileSync(researchPage, renderResearchPage(readFileSync(researchPage, 'utf8'), JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'))));

// (c2) llms.txt — GENERATED, never copied.
//
// The file this overwrites was hand-written and, measured on production
// 2026-08-29, advertised a retired price list: "Launch $9/mo", "Grow $19/mo",
// "Scale $49/mo" and four add-on modules that exist nowhere in `plans.ts`, on
// /pricing, or in the app. The human-facing page was correct throughout — only
// the machine-readable file was wrong, which is the worst way round for a
// product that measures whether answer engines quote its customers accurately.
//
// `Home Page/site/llms.txt` was DELETED rather than left to be overwritten: a
// stale source file that the build happens to replace is a trap for whoever
// edits the obvious-looking one next. `scripts/build-llms.mjs` builds it. Its pricing line
// (owner 2026-10-22: /pricing included) comes from the vendored pricing-v2 ladder, so it is
// written in (d2), after packages/db is bundled; see `llms.txt, priced` below.

// (c2a) sitemap <lastmod> — each URL's page, dated by its last commit
// (scripts/sitemap-lastmod.mjs says why the source sitemap carries none).
const sitemapOut = path.join(pub, 'sitemap.xml');
let datedUrls = 0;
writeFileSync(sitemapOut, addLastmod(readFileSync(sitemapOut, 'utf8'), (file) => {
  const d = pageLastmod(file, site, repo);
  if (d) datedUrls += 1;
  return d;
}));

// (c3) the free tools' scripts — BUILT from apps/web's own modules, never
// copied (scripts/build-public-tools.mjs says why). /agent-readiness loads
// agent-readiness-result.js; without it the scan runs and the result never
// renders, so a build that cannot produce it fails here. Both tool pages load
// webmcp-trial.js (apps/web/src/free-tools/webmcp-trial.js says why it must
// be a script); Chrome's origin-trial token goes into it on PRODUCTION only,
// when the deploy carries WEBMCP_TRIAL_TOKEN, and the dashboard's injector
// stops using it after the trial's last day.
const trialToken = isProd ? (process.env.WEBMCP_TRIAL_TOKEN ?? '').trim() : '';
const publicTools = await buildPublicTools({ outdir: pub, trialToken });
const trialArmed = trialToken
  ? 'token built in (adapter.js injects it until the trial ends)'
  : `no token (${isProd ? 'no WEBMCP_TRIAL_TOKEN on this build' : 'staging'}): injects nothing`;

// (d) the app bundle: auth gate armed, data fetches relative-path.
// vite's exports map hides ./bin, so locate the package root via its
// package.json and join the bin path by hand.
const DASHBOARD_SENTRY_DSN = 'https://examplePublicKey@o0.ingest.sentry.io/0';
const requireFromWeb = createRequire(path.join(webDir, 'package.json'));
const viteBin = path.join(path.dirname(requireFromWeb.resolve('vite/package.json')), 'bin', 'vite.js');
if (!existsSync(viteBin)) fail(`vite bin not found at ${viteBin}`);
const build = spawnSync(process.execPath, [viteBin, 'build', '--base=/app/'], {
  cwd: webDir,
  stdio: 'inherit',
  // VITE_MCP_BASE='' as well: without it the API/MCP console's local-listener
  // fallback (http://127.0.0.1:8790) shipped to convertlyft.example, and the
  // Developer room fetched the owner's own laptop — measured 2026-09-03.
  // scripts/tests/app-bundle-same-origin.test.ts pins every such fallback.
  // VITE_SENTRY_DSN (MVP launch S9): a DSN is a PUBLIC address by design — it
  // ships inside the browser bundle and can only receive events — which is why
  // it may sit in this file where a key may not. The server half reads its own
  // SENTRY_DSN from the Vercel project instead.
  env: {
    ...process.env,
    VITE_AUTH_GATE: '1',
    VITE_CONNECT_BASE: '',
    VITE_MCP_BASE: '',
    VITE_SENTRY_DSN: DASHBOARD_SENTRY_DSN,
  },
});
if (build.status !== 0) fail(`vite build exited ${build.status}`);
if (!existsSync(path.join(dist, 'index.html'))) fail('vite build produced no dist/index.html');
cpSync(dist, path.join(pub, 'app'), { recursive: true });

// (d-demo) CVL-388 S34: the /try interactive demo IS the dashboard, built from the stills harness
// (scripts/app-stills: the real components, every read answered in the browser from labelled demo
// fixtures, nothing reaching a server) and served at /demo/. try.html frames it.
const demoOut = path.join(pub, 'demo');
const demo = spawnSync(process.execPath, [viteBin, 'build', '--config', path.join(repo, 'scripts', 'app-stills', 'vite.config.mjs'), '--base=/demo/', '--outDir', demoOut, '--emptyOutDir'], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env, VITE_CONNECT_BASE: '', VITE_MCP_BASE: '' },
});
if (demo.status !== 0) fail(`demo build exited ${demo.status}`);
if (!existsSync(path.join(demoOut, 'index.html'))) fail('the demo build produced no demo/index.html');
// CVL-398: a visitor-facing title, noindex and the favicon on the served /demo (scripts/demo-head.mjs).
writeFileSync(path.join(demoOut, 'index.html'), demoHead(readFileSync(path.join(demoOut, 'index.html'), 'utf8')));
// CVL-487: the back-to-site link /demo's head loads (shown only when /demo is not framed by /try).
writeFileSync(path.join(demoOut, 'back-link.js'), DEMO_BACK_JS);
// (d-tag) the app shell reports to its own workspace — PROD ONLY, like (c1).
// Only index.html: it is the one page a signed-in person loads.
if (isProd) {
  const shell = path.join(pub, 'app', 'index.html');
  writeFileSync(shell, injectDogfoodTag(readFileSync(shell, 'utf8'), APP_PUBLIC_KEY));
}

// (d0) THE REPORT PAGE'S OWN FILES, for staging/middleware.js (SEO-1 story 31).
// On an agency's own domain the middleware serves a share link's page and the
// files that page loads, and 404s the rest — the dashboard's bundle included.
// Which files those are is Vite's to say, in the build manifest
// (apps/web/vite.config.js `manifest: true`); report-host.mjs walks the report
// entry's imports, and the list is written beside the middleware at (d2). The
// manifest itself is then taken out of what is served: it names every chunk of
// the dashboard, and nothing needs to read it over HTTP.
const viteManifest = path.join(dist, '.vite', 'manifest.json');
if (!existsSync(viteManifest)) fail('vite build wrote no .vite/manifest.json (apps/web/vite.config.js manifest: true)');
const reportAssets = reportAssetsFromManifest(JSON.parse(readFileSync(viteManifest, 'utf8')));
if (!reportAssets.some((f) => /^\/app\/assets\/report-[^/]+\.js$/.test(f))) {
  fail(`the build manifest names no report entry script: ${JSON.stringify(reportAssets).slice(0, 200)}`);
}
// (d0-admin) THE ADMIN CONSOLE (admin module A1): kept on production only, where
// the middleware serves it on admin.convertlyft.example alone; every other build
// removes the page and its own files (apps/web/report-host.mjs adminBuildPlan).
const adminPlan = adminBuildPlan(JSON.parse(readFileSync(viteManifest, 'utf8')), isProd);
for (const served of adminPlan.remove) rmSync(path.join(pub, ...served.split('/').filter(Boolean)), { force: true });
rmSync(path.join(pub, 'app', '.vite'), { recursive: true, force: true });

// (d1) the four tag artifacts, at the ORIGIN ROOT.
//
// `packages/tracker/src/lanes.ts` loads both optional lanes as
// `scriptOrigin + '/heatmap.js'` and `scriptOrigin + '/replay.js'`, and
// `scriptOrigin` is `new URL(script.src, location.href).origin` — an ORIGIN,
// so that path is the root whatever directory the tag itself came from. vite
// copies `apps/web/public` into `dist`, so before this step the three files
// rode the `/app/` copy above and landed at `/app/heatmap.js`. The lanes asked
// the root, got staging's 404, and never started: no error, no symptom, the
// features simply did not run.
//
// SOURCE is `apps/web/public` — the committed artifacts, the same bytes prod
// serves (scripts/prod-freshness.mjs hashes that exact file against
// https://convertlyft.example/tracker.js). `packages/tracker/dist` is gitignored,
// so sourcing from there would make this build depend on someone having run
// the tracker build first — the same silent-absence failure this step guards
// against. Rebuilding here would be worse: staging would serve bytes prod does
// not have. Rebuilding is a deploy step, and it is the owner's.
//
// The `/app/` copies stay. They cost nothing, they come from this same source
// via vite's publicDir, and removing them would be a second change to the
// dashboard bundle for no gain.
//
// `tracker-main.js` is here for the same reason as the two lanes, by a
// different mechanism. The bug-report sweep split the tag: `tracker.js` is now
// a ~1 KB shim that buffers events and injects `origin + '/tracker-main.js'`
// (packages/tracker/src/boot.ts), and that second file carries every real
// handler. It resolves at the ORIGIN ROOT exactly like the lanes, so without
// this line it rides the `/app/` copy only, 404s at the root, and the buffer is
// never drained — the site reports nothing at all. boot.ts swallows the failure
// in a `catch {}`, so there is no console line and no missing pixel to see it
// by. This is the same silent absence the lanes had, one file later.
//
// scripts/tests/staging-lane-artifacts.test.ts reads the names below.
const webPublic = path.join(webDir, 'public');
// T4: tracker.js is the LITE boot; tracker-swaps.js (the full boot) is read by the serve route from
// public/; swap.js is what a lite tag's ?cvl_preview loads.
const laneArtifacts = ['tracker.js', 'tracker-swaps.js', 'tracker-main.js', 'heatmap.js', 'picker.js', 'rec.js', 'swap.js']; // CVL-582 S11: no replay.js
for (const f of laneArtifacts) {
  if (!existsSync(path.join(webPublic, f))) fail(`lane artifact missing: ${f}`);
  cpSync(path.join(webPublic, f), path.join(pub, f));
}

// (d2) vendor the API delegates into staging/ — a Vercel deploy uploads only
// the linked directory, so the wrappers must not import ../../../apps/*.
const vendor = path.join(repo, 'staging', 'vendor');
rmSync(vendor, { recursive: true, force: true });
const vendorWeb = path.join(vendor, 'web');
mkdirSync(vendorWeb, { recursive: true });
// The report page's files, read at (d0), as the module staging/middleware.js imports.
writeFileSync(path.join(vendorWeb, 'report-assets.mjs'),
  `// Generated by scripts/build-staging.mjs from the Vite manifest. Do not edit.\nexport default ${JSON.stringify(reportAssets, null, 1)};\n`);
// The admin console's files (A1), the same way: { all, only } on production, { all: [], only } elsewhere.
writeFileSync(path.join(vendorWeb, 'admin-assets.mjs'),
  `// Generated by scripts/build-staging.mjs from the Vite manifest. Do not edit.\nexport default ${JSON.stringify(adminPlan.vendored, null, 1)};\n`);
// CVL-607 / CVL-602 R2: the built /seo-audit page (the dogfood tag already in it on --prod), which
// staging/api/scan/page.mjs serves with a finished scan's share tags and its report. From the deployment itself, never
// fetched over HTTP. Read after every step that writes the page.
writeFileSync(path.join(vendorWeb, 'seo-audit-page.mjs'),
  `// Generated by scripts/build-staging.mjs from staging/public/seo-audit.html. Do not edit.\nexport default ${JSON.stringify(readFileSync(path.join(pub, 'seo-audit.html'), 'utf8'))};\n`);

// connect-server is TypeScript (node type-stripping locally); esbuild-bundle the
// three modules the connect wrapper needs into plain ESM, pg kept external.
// THE JS API, NOT `node <esbuild-bin>` — that spelling is Windows-only and it
// shipped a build that could not run on Linux.
//
// `esbuild/bin/esbuild` is a JS shim on Windows and the NATIVE ELF EXECUTABLE on
// Linux. Handing the latter to `node` makes it read the ELF header as source:
//
//   /home/runner/.../esbuild/bin/esbuild:1
//   ELF^B^A^A
//   SyntaxError: Invalid or unexpected token
//
// Measured on the first run of `deploy-staging.yml` (32749503704) — green on a
// developer's Windows machine, red the first time a Linux runner touched it.
// The JS API has no platform-specific spelling at all, so this class of defect
// cannot come back by choosing the wrong path.
const esbuild = await import('esbuild');

// `server-only` is a Next.js marker package with no runtime behaviour, imported
// by 42 files under `.archive/web/lib`. It resolved on a developer machine only
// because `.archive/web/node_modules/` still exists there — gitignored, left
// over from when the Next app was live — and it cannot exist on CI, which is
// where run 32750581746 found it. See the stub for why it is stubbed rather
// than installed or marked external.
const STUBS = stubs(repo); // scripts/staging-bundle.mjs: shared with the web bundle's CI proof
for (const [name, file] of Object.entries(STUBS)) {
  if (!existsSync(file)) fail(`stub for '${name}' missing at ${file}`);
}

// The CJS shim every bundle carries, and why: scripts/staging-bundle.mjs (CJS_SHIM), with the other shared options.

const CHANGELOG = readChangelogDir(path.join(repo, '.archive', 'web', 'lib', 'changelog'));

// CVL-466: Convertlyft-API-Version on every /api response, from one vercel.json header rule stamped here with the
// newest changelog entry — API_VERSION, read the way .archive/web/lib/api-version.ts reads it. The committed file never
// carries the rule, so no second copy of the version exists to go stale (scripts/api-version-header.mjs says why).
// A local build leaves staging/vercel.json with one added line: do not commit it.
const vercelJson = path.join(repo, 'staging', 'vercel.json');
writeFileSync(vercelJson, stampApiVersion(readFileSync(vercelJson, 'utf8'), CHANGELOG[0].version));

/** One shape for all three bundles; only entry points and destination differ. */
function bundle(what, { entryPoints, outbase, outdir, splitting = false, external = [] }) {
  try {
    esbuild.buildSync({ ...bundleOptions({ repo, changelog: CHANGELOG, external, splitting }), entryPoints, outbase, outdir });
  } catch (error) {
    fail(`esbuild ${what} bundle failed: ${error?.message ?? error}`);
  }
}

// CVL-480 item 2: apps/web, BUNDLED from the modules staging imports (scripts/staging-bundle.mjs says why the
// hand-kept list is gone). One bundle with shared chunks; the two generated files above stay beside it, external.
{
  const entries = webEntries(path.join(repo, 'staging'));
  if (entries.length === 0) fail('no staging function imports vendor/web: the entry scan found nothing');
  bundle('apps/web', { entryPoints: entries.map((f) => path.join(webDir, f)), outbase: webDir, outdir: vendorWeb, splitting: true, external: WEB_EXTERNAL });
  for (const f of entries) {
    if (!existsSync(path.join(vendorWeb, f))) fail(`web bundle produced no ${f}`);
  }
}

const connectDir = path.join(repo, 'apps', 'connect-server');
bundle('connect-server', {
  entryPoints: [
    path.join(connectDir, 'server.ts'),
    path.join(connectDir, 'lib', 'config.ts'),
    path.join(connectDir, 'lib', 'connections-store.ts'),
    // Admin A5: the Overview reads THE switch (PAID_PLANS_OPEN), not a copy of it.
    path.join(connectDir, 'lib', 'early-access.ts'),
    // Admin A3: "Change paid plan" (api/admin/plans*) reuses the plan-change calls.
    path.join(connectDir, 'lib', 'stripe-client.ts'),
    path.join(connectDir, 'lib', 'stripe-env.ts'),
    // Admin A4: a publish that moves subscribers schedules them through 0270's schedule path (api/admin/pricing/run).
    path.join(connectDir, 'lib', 'stripe-subscription.ts'),
  ],
  outbase: connectDir,
  outdir: path.join(vendor, 'connect'),
  // C12 (SPEED-SCALE-BUILD): the scanner and fix modules are lazy import()s,
  // so splitting puts them and the TypeScript compiler in their own chunks
  // instead of every /connect cold start loading it.
  splitting: true,
});

// The packages/db modules the two TRACKER-FACING ingest routes import —
// `api/heatmap/ingest.mjs` and `api/replay/ingest.mjs`. Same reason as above: a
// Vercel deploy uploads only `staging/`, so a route cannot reach
// `../../packages/db/src/*.ts` at run time. They are bundled rather than
// re-typed BY DESIGN: a hand-written copy of the point validator in this
// directory is exactly the drift that made the archived route silently write
// four columns as NULL, and a hand-written copy of `storeReplayChunk` would be
// a second version of the advisory lock, the byte ceiling and the
// duplicate-chunk rule. Each entry bundles to one file — heatmap-points imports
// a TYPE from ./driver and the importless `ingest-caps` leaf (CVL-895), ua-denylist imports nothing, and replay imports a
// type plus the importless `replay-retention` leaf, which esbuild inlines.
//
// scripts/tests/staging-delegates.test.ts reads both arrays below and checks
// them against what `staging/api/**` actually imports.
const dbDir = path.join(repo, 'packages', 'db', 'src');
//
// `workspace-provision.ts` and `lifecycle-email-send.ts` are here for the OAuth
// callback (`api/_lib/gate.mjs`, MVP-LAUNCH S4): sign-up through Google or
// GitHub calls the same `provisionWorkspace` and `sendWelcomeEmail` the email
// path does. Their relative imports are inlined; only `node:crypto` stays bare.
//
// `signup-stitch.ts` is the same callback's S34 stitch (the internal-browser
// tag, the signup attribution row, the claim outcome): the one module the
// password login also imports through @convertlyft/db, so both doors share it.
const dbModules = [
  'heatmap-points.ts', 'ua-denylist.ts',
  'recording-paths.ts', // CVL-462 part B: heatmap ingest enforces skip / mask (importless leaf)
  'workspace-provision.ts', 'lifecycle-email-send.ts', 'server-errors.ts',
  'signup-stitch.ts',
  // S33 - the email-me-when-ready door of the free scan (api/scan-email.mjs).
  'scan-report-email.ts',
  // S35 - the wall test door of the free scan (api/scan-wall.mjs).
  'seo-wall-experiment.ts',
  // 0258 - the platform sinks: api/internal/sink.mjs and api/webhooks/resend.mjs.
  'platform-sinks.ts',
  // 0254 - admin A2: credit grant / clawback behind api/admin/credits/*.
  'credit-admin.ts',
  // 0255 - admin A3: promo codes (api/admin/promos*, the ?promo= sign-up door
  // in api/_lib/gate.mjs) and plan overrides (api/admin/plans*).
  'promo.ts', 'promo-admin.ts', 'plan-overrides.ts',
  // 0260 (A8) - the ops alerter (api/ops-alerts.mjs), its send-only bot, and the
  // rules + job registry the Alerts tab reads (api/admin/alerts.mjs).
  'ops-alerter.ts', 'ops-telegram.ts', 'ops-alerts.ts',
  // CVL-379: the CVA hook that wraps the ops bot sender (api/ops-alerts.mjs).
  'ops-alert-hook.ts',
  // 0259 - admin A7: the crawl re-run behind api/admin/jobs (startSiteCrawl).
  'spider-crawl.ts',
  // 0267: the replay admission (tracker-config) and the phase switch it reads.
  'usage-counters.ts', 'paid-plans.ts', 'replay-retention.ts',
  // 0256 - admin A4: price books behind api/admin/pricing* (tab 11).
  'price-book.ts', 'price-book-admin.ts', 'price-book-notices.ts',
  // Pricing v2 V1: the ladder behind /pricing (CVL-448 (a): the only /pricing page).
  'pricing-v2.ts',
  // CVL-585: the affiliate terms behind the computed parts of /affiliates (scripts/affiliates-page.mjs).
  'affiliates.ts',
  // 0296 (H7): customer two-step sign-in recovery codes (api/auth/mfa.mjs).
  'mfa-recovery.ts',
  // Q38 (0309): the notice after an admin resets a customer two-step sign-in (api/admin/controls/run.mjs).
  'two-step-reset-notice.ts',
  // E4 (SPEED-SCALE-BUILD): the /rec.js upload lane (api/replay/rec.mjs) and its object store.
  'rec-ingest.ts', 'replay-store.ts',
  // E12 (SPEED-SCALE-BUILD): the replay asset proxy (api/replay/asset.mjs).
  'replay-assets.ts',
  // Audit 1.1: the event lane origin rule, shared by the replay, rec and heatmap lanes.
  'ingest-origin.ts',
  // R3 (2026-10-17): datacenter addresses are bots in the replay and rec lanes too.
  'datacenter-ip.ts',
  // CVL-569 (owner Q45b): so are the published Google crawler and user-triggered fetcher addresses in the rec lane.
  'google-ip.ts',
  // CVL-372 S2: the Health tab judge and the service registry (api/admin/health.mjs).
  'ops-health.ts',
  // Shopify T15 (D6): the one-time link from the Shopify app, spent by api/shopify/link.mjs.
  'shopify-link.ts',
  // CVL-444 S51 (0453): the runtime flag reader (api/admin/flags.mjs; every staging handler that reads a flag).
  'runtime-flags.ts',
  // CVL-582 S17c: the events of a visit, from the cold archive once its month is dropped (api/stats: /session).
  'events-read.ts',
  // CVL-968 (a): the staging pools time their connects (_lib/db.mjs). A .mjs source: no apostrophe here, the
  // list is read by scripts/tests/staging-delegates.test.ts.
  'pool-wait-flush.mjs',
];
for (const f of dbModules) {
  if (!existsSync(path.join(dbDir, f))) fail(`db module missing: ${f}`);
}
bundle('packages/db', {
  entryPoints: dbModules.map((f) => path.join(dbDir, f)),
  outbase: dbDir,
  outdir: path.join(vendor, 'db'),
});
// The routes import these paths by name; a rename upstream must fail the BUILD,
// not the first request after a deploy.
const dbBundles = [
  'heatmap-points.mjs', 'ua-denylist.mjs',
  'recording-paths.mjs',
  'workspace-provision.mjs', 'lifecycle-email-send.mjs', 'server-errors.mjs',
  'signup-stitch.mjs', 'scan-report-email.mjs', 'seo-wall-experiment.mjs',
  'platform-sinks.mjs',
  'credit-admin.mjs',
  'promo.mjs', 'promo-admin.mjs', 'plan-overrides.mjs',
  'ops-alerter.mjs', 'ops-telegram.mjs', 'ops-alerts.mjs', 'ops-alert-hook.mjs',
  'spider-crawl.mjs',
  'usage-counters.mjs', 'paid-plans.mjs', 'replay-retention.mjs',
  'price-book.mjs', 'price-book-admin.mjs', 'price-book-notices.mjs',
  'pricing-v2.mjs',
  'affiliates.mjs',
  'mfa-recovery.mjs',
  'two-step-reset-notice.mjs',
  'rec-ingest.mjs', 'replay-store.mjs',
  'replay-assets.mjs',
  'ingest-origin.mjs',
  'datacenter-ip.mjs',
  'google-ip.mjs', // CVL-569
  'ops-health.mjs',
  'shopify-link.mjs',
  'runtime-flags.mjs',
  'events-read.mjs',
  'pool-wait-flush.mjs',
];
for (const f of dbBundles) {
  if (!existsSync(path.join(vendor, 'db', f))) fail(`db bundle produced no ${f}`);
}
// llms.txt, priced (c2): the same vendored ladder staging/api/pricing.mjs renders /pricing from.
{
  const v2 = await import(pathToFileURL(path.join(vendor, 'db', 'pricing-v2.mjs')).href);
  writeFileSync(path.join(pub, 'llms.txt'), generateLlmsTxt({ pricing: llmsPricing(v2, { trialOn: homeHasTrial(v2) }) }));
  // CVL-585: /affiliates' earnings table and Apply links, computed from the same ladder and the vendored terms.
  const aff = await import(pathToFileURL(path.join(vendor, 'db', 'affiliates.mjs')).href);
  const affPage = path.join(pub, 'affiliates.html');
  writeFileSync(affPage, renderAffiliatesPage(readFileSync(affPage, 'utf8'), { steps: v2.PRO_STEPS, terms: aff.AFFILIATE_TERMS, join: aff.AFFILIATES_JOIN }));
}
// CVL-372 S3: the API routes the Health tab joins to route timing (a function cannot list the others).
writeFileSync(path.join(vendor, 'db', 'api-routes.json'), JSON.stringify(listApiRoutes(path.join(repo, 'staging', 'api'))));
// CVL-388: the function-served /pricing carries the dogfood tag too (staging/api/pricing.mjs TAG_SOURCES).
// Prod only, as (c1): staging and previews get an injector that changes nothing.
writeFileSync(path.join(vendor, 'dogfood-tag.mjs'), isProd
  ? readFileSync(path.join(repo, 'scripts', 'dogfood-tag.mjs'), 'utf8')
  : 'export const injectDogfoodTag = (html) => html;\n');

// (d3) vendor the ARCHIVED Next API surface into staging/vendor/archive/ —
// 83 handlers convertlyft.example still serves and this build otherwise would not.
//
// NO HAND-WRITTEN LIST. The two arrays above went stale in review twice, which
// is why scripts/tests/staging-delegates.test.ts exists; a third array of 83
// names would go stale on the first archived route anyone added. The entry list
// is GLOBBED (scripts/archive-routes.mjs) and
// scripts/tests/417-archive-route-table.test.ts walks the tree independently to
// prove the walker has not started filtering.
//
// ONE esbuild invocation, every route an entry point, `--splitting` on: the
// shared graph (@convertlyft/db, the auth helpers, the SEO stack) dedupes into
// chunks instead of being copied 83 times, and each generated route file loads
// its own bundle with a LAZY `import()` so a request to /api/ingest does not
// pull the TypeScript compiler that /api/connect/github/scan bundles. pg stays
// external exactly as the two bundles above keep it — staging/package.json
// depends on it.
//
// A route that fails to bundle fails THE BUILD: esbuild takes them all at once
// and exits non-zero on the first error, which is the only way a missing export
// upstream surfaces before a deploy rather than after it.
//
// (d4) below then writes ONE FUNCTION FILE PER ROUTE at its real path under
// staging/api/. That is not a style choice — see nativeRoutePattern() in
// scripts/archive-routes.mjs for the measurement: a `[[...path]].mjs` in
// Vercel's zero-config /api directory matches exactly ONE segment, so a single
// catch-all served /api/ingest and 404'd /api/reports/kpi.
const archive = path.join(vendor, 'archive');
const archiveRouteList = archiveRoutes();
if (archiveRouteList.length === 0) fail('archive route table is empty — the walker found no route.ts');
bundle('archived API', {
  entryPoints: archiveRouteList.map((r) => r.file),
  outbase: ARCHIVE_API,
  outdir: archive,
  splitting: true,
});
// The table names each emitted file by path; a chunk esbuild did not write is a
// 500 on the first request to that route, so check every one of them here.
const archiveMissing = archiveRouteList.filter((r) => !existsSync(path.join(archive, ...r.out.split('/'))));
if (archiveMissing.length > 0) {
  fail(`archived API bundle produced no output for: ${archiveMissing.map((r) => r.pattern).join(', ')}`);
}

// (d4) materialise one function file per archived route, at its real path, so
// Vercel's own filesystem routing does the URL matching.
//
// CLEAN FIRST, FROM A MANIFEST. `staging/api` holds hand-written wrappers and
// generated ones in the same tree, and there is no way to tell them apart by
// path. So the build records exactly what it wrote and deletes exactly that
// before writing again — never a glob, never a directory wipe. A route deleted
// from the archive therefore takes its function with it, and a hand-written
// wrapper is never in reach of the cleaner in the first place.
const manifestPath = path.join(STAGING_API, MANIFEST);
const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { generated: [] };
const cleaned = cleanGenerated(STAGING_API, previous.generated ?? []);

// Whatever `.mjs` remains under staging/api without the generated marker is
// hand-written. `_`-prefixed names are skipped because Vercel does not route
// them.
const natives = nativeRouteFiles(STAGING_API);
const { generate, skipped } = planGeneration(archiveRouteList, natives);
if (generate.length === 0) fail('no archived route files to generate — every route was claimed as native?');

for (const route of generate) {
  const target = path.join(STAGING_API, ...route.target.split('/'));
  // A target that already exists here is a hand-written file the plan did not
  // recognise. Writing over it would replace a gated wrapper with an ungated
  // archived handler and nobody would see it in a diff, because the result is
  // gitignored. Fail instead — always.
  if (existsSync(target)) fail(`generated route would overwrite a hand-written file: staging/api/${route.target}`);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, generatedSource(route));
}
const generatedTargets = generate.map((r) => r.target);
writeFileSync(
  manifestPath,
  `${JSON.stringify({ generated: generatedTargets, skippedAsNative: skipped }, null, 2)}\n`,
);
writeFileSync(path.join(STAGING_API, '.gitignore'), gitignoreSource(generatedTargets));

// (e) manifest — what the deploy will actually serve.
function walk(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = walk(full);
      files += sub.files;
      bytes += sub.bytes;
    } else {
      files += 1;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

const required = ['index.html', '404.html', 'robots.txt', 'llms.txt', path.join('app', 'index.html'),
  path.join('chat', 'loader.js'), path.join('app', 'widget.html'), path.join('app', 'report.html'),
  // S39 — the free agent-readiness tool's result script, and its trial script.
  'agent-readiness-result.js', 'webmcp-trial.js',
  // CVL-602 R2: a finished /seo-audit?scan= result's hydration.
  'seo-audit-report.js',
  // S20 (SEO room rebuild) — the homepage's two read-only WebMCP script tools.
  'site-webmcp.js',
  // Front-end epic slice 5 — every marketing page swaps its header for a signed-in visitor.
  'signed-in.js',
  // CVL-388 (owner to-do d7895a21): the ≡ menu as a real button on every marketing page.
  'nav-menu.js',
  // CVL-388 S34: /developers opens a folded reference section when a link lands on an anchor inside it.
  'doc-anchors.js',
  // CVL-446: the legal pages' find_in_policy tool reads ?q and opens the page at the section that mentions it.
  'policy-find.js',
  // CVL-593 kit polish: the Copy button under each block of words on /affiliates/kit.
  'kit-copy.js', ...laneArtifacts];
const missing = required.filter((rel) => !existsSync(path.join(pub, rel)));
if (missing.length > 0) fail(`required files missing after build: ${missing.join(', ')}`);

// ---------------------------------------------------------------------------
// (f) THE NEXT APP IS NO LONGER ASSEMBLED — W7 ARCHIVED 2026-08-29, owner's call.
//
// This step used to produce a SECOND output beside `staging/public`: it spawned
// `scripts/w7-api-mirror.mjs` to mirror all 86 archived handlers into
// `apps/web-w7/pages/api`, and copied the four tag artifacts to that app's
// public root, because `deploy-staging.yml` deployed the Next app.
//
// WHAT SETTLED IT. The comment this replaces said "the production cutover is
// then one line in one workflow, taken deliberately". That line was never
// taken: convertlyft.example served `staging/` throughout, `convertlyft-w7.
// vercel.app` is a 404, and W7 reached only `staging.convertlyft.example` behind
// the Vercel SSO wall. Measured 2026-08-29 the two apps' rooms had diverged in
// BOTH directions — W7 alone had Billing, Install, Destinations and Swaps;
// Gen 2 alone had the whole GitHub ship loop (`/connect/github/install|scan|
// push|revoke|asset`), which is what `agent.html` sells. The four rooms were
// carried into `apps/web`, and the app that is actually in production became
// the only app.
//
// The mirror script and the Next app are in `.archive/web-w7/`, together, so a
// reader who wants the surface back has both halves rather than a generator
// with nothing to generate into.

const total = walk(pub);
const app = walk(path.join(pub, 'app'));
const archiveBundle = walk(archive);
const scanned = archiveRouteFiles().length;
console.log('');
console.log('build-staging manifest');
console.log(`  staging/public          ${total.files} files, ${(total.bytes / 1024).toFixed(0)} KB`);
console.log(`  marketing (top-level)   ${marketingFiles} entries copied from Home Page/site (serve.mjs excluded)`);
console.log(`  app bundle (/app)       ${app.files} files, ${(app.bytes / 1024).toFixed(0)} KB (VITE_AUTH_GATE=1, VITE_CONNECT_BASE='', VITE_MCP_BASE='')`);
console.log(`  lane artifacts (root)   ${laneArtifacts.join(', ')} from apps/web/public — where the tag resolves them`);
console.log(`  free-tool results       ${publicTools.map((f) => path.basename(f)).join(', ')}, built from apps/web/src/free-tools`);
console.log(`  WebMCP trial (site)     ${trialArmed}`);
console.log(`  sitemap lastmod         ${datedUrls ? `${datedUrls} URLs dated from git` : 'none (shallow clone or no git: no date rather than a wrong one)'}`);
console.log(
  isProd
    ? `  robots.txt              PROD variant, kept from Home Page/site (indexable)`
    : `  robots.txt              staging variant (Disallow: /)`,
);
console.log(
  isProd
    ? `  dogfood tag             injected into ${taggedPages} marketing pages (PROD only)`
    : `  dogfood tag             not injected (staging stays out of the dogfood workspace)`,
);
console.log(
  platformStats
    ? `  platform figures        ${platformStats.events.display} events, ${platformStats.visits.display} visits (as of ${platformStats.as_of})`
    : `  platform figures        none (${isProd ? 'the endpoint did not answer' : 'not a --prod build'}): the home line shows the listings alone`,
);
console.log(
  `  archived API bundle     ${archiveRouteList.length} of ${scanned} routes, ` +
    `${archiveBundle.files} files, ${(archiveBundle.bytes / 1024 / 1024).toFixed(1)} MB`,
);
console.log(`  generated functions     ${generatedTargets.length} files under staging/api (one per route, gitignored)`);
// The skips are the interesting half: each one is an archived URL a
// hand-written wrapper already answers, and generating over it would have
// replaced a gated handler with an ungated one.
console.log(`  kept native             ${skipped.length} routes already claimed by a hand-written wrapper`);
for (const s of skipped) console.log(`      ${s.pattern.padEnd(42)} -> staging/api/${s.by}`);
// A path that USED to be generated and is now a committed file. Reported, not
// silent: it means a stale manifest entry, and the next build's manifest drops
// it. Silence here is how six committed wrappers would have been deleted.
if (cleaned.keptHandWritten.length > 0) {
  console.log(`  stale manifest entries  ${cleaned.keptHandWritten.length} now hand-written — kept, not deleted`);
  for (const rel of cleaned.keptHandWritten) console.log(`      staging/api/${rel}`);
}
// Printed on EVERY build, not buried in a source comment: a route nothing can
// serve is a contract convertlyft.example keeps and staging does not, and the only
// way that gets fixed is somebody reading it here.
if (QUARANTINE.length > 0) {
  console.log(`  NOT SERVED              ${QUARANTINE.join(', ')} — see QUARANTINE in scripts/archive-routes.mjs`);
}
console.log(`  API version header      Convertlyft-API-Version: ${CHANGELOG[0].version} on /api/:path* (staging/vercel.json, stamped)`);
console.log(`  required files          ${required.join(', ')} — all present`);

