import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';
import type { Reporter } from 'vitest/node';
import DurationSequencer from './scripts/test-setup/sequencer';

// CVL-388 test-infra: the lists are found from the working directory up (drift-check imports a transpiled copy).
const repoFile = (rel: string, dir = process.cwd()): string =>
  existsSync(join(dir, rel)) || dirname(dir) === dir ? join(dir, rel) : repoFile(rel, dirname(dir));
const listed = (name: string): string[] =>
  JSON.parse(readFileSync(repoFile(`scripts/test-setup/${name}.json`), 'utf8')).files.map((f: { file: string }) => f.file);
export const QUARANTINE = listed('quarantine');
export const RETIRED = listed('retired');

/**
 * Tests run in UTC, like prod (Supabase). pglite inherits the host timezone,
 * so a machine east of UTC rolls `::date` at LOCAL midnight while event
 * timestamps stay UTC — measured 2026-08-13 00:xx Gulf time: data_floor in
 * 83-seo-substrate jumped a day ahead of every just-seeded session and four
 * window tests returned empty rows; the same suite is green a minute earlier
 * or with TZ=UTC. Set here (before any Date use) so the main process and
 * every spawned fork inherit it.
 */
process.env.TZ = 'UTC';

/**
 * Fork sizing — TWO, on every machine, and this number is load-bearing.
 *
 * What forks endanger is the MAIN process: it is the vite-node transform
 * server AND the reporter host AND the other end of every worker RPC, and the
 * workers' RPC client has a HARD-CODED 60s timeout (birpc `DEFAULT_TIMEOUT`;
 * `createForksRpcOptions` passes no override, so nothing in this file can
 * change it). A main process that cannot answer `onTaskUpdate` inside a minute
 * makes the worker throw, and the run then exits 1 with every test green — see
 * the reporter below.
 *
 * MEASURED on one 16-core workstation, back to back, when every test booted
 * its own pglite (a real Postgres compiled to WASM) plus migrations:
 *
 *   maxForks 4 -> 763s wall, 918/918 green, **exit 1** on that RPC timeout
 *   maxForks 2 -> 1116s wall, 918/918 green, exit 0
 *
 * CVL-112 made the tests share ONE pglite per fork (apps/web/tests/helpers.ts)
 * instead of adding forks — that per-test boot was what the starvation was
 * made of. MEASURED on the same workstation afterwards, 920/920 green and
 * exit 0 on every run:
 *
 *   maxForks 2 -> 211s wall
 *   maxForks 4 -> 168s wall, then 154s
 *
 * Four forks is still faster, and it no longer reproduced the failure. It
 * stays at two anyway: two is what a 2-vCPU GitHub runner can host without
 * leaving the main process nothing, and that runner is the machine this
 * protects — it was not measured, so raising the number on a 16-core box would
 * be raising it on reasoning. That is also why this does not branch on
 * `process.env.CI`: the old `CI ? 2 : 3` quietly ran the RISKIER setting
 * locally, where the suite is run most, and never said why the two numbers
 * differed.
 */
const MAX_FORKS = 2;

/**
 * Vitest counts "unhandled errors" separately from test failures: the run
 * state is computed from the modules only (all green -> "passed"), while
 * `_checkUnhandledErrors` sets `process.exitCode = 1` on the side. So a run
 * CAN be simultaneously all-green and exit 1, and the only honest way to stop
 * that is `dangerouslyIgnoreUnhandledErrors` — which would also swallow a real
 * unhandled rejection escaping the code under test. Strictly worse.
 *
 * It cannot be made impossible, so it is made self-explaining. A run that ends
 * green with unhandled errors prints what happened, why the exit code
 * disagrees with the summary above it, and what to do — instead of leaving a
 * human to recognise `[vitest-worker]: Timeout calling "onTaskUpdate"` as
 * infrastructure rather than a bug in their branch. An exit code nobody can
 * explain is an exit code people learn to ignore.
 */
/**
 * The one case the exit code is corrected for, as a function so it can be
 * tested without running a suite and without a process exiting. A reporter's
 * side effect is the last thing anyone would think to write a test for, and
 * this one can turn a red build green — so it is the first.
 */
export function onlyHarnessTimeouts(reason: string, messages: readonly string[]): boolean {
  return reason === 'passed' && messages.length > 0 && messages.every((m) => m.includes('Timeout calling'));
}

const explainGreenFailure: Reporter = {
  onTestRunEnd(_modules, unhandledErrors, reason) {
    if (reason !== 'passed' || unhandledErrors.length === 0) return;
    const messages = unhandledErrors.map((e) => String(e?.message ?? e));
    const rpcTimeout = messages.some((m) => m.includes('Timeout calling'));
    // MEASURED ON cvl-ci, 2026-08-19, full suite, back to back on an idle box
    // with the runner service stopped:
    //
    //   forks 2   867s   330/330 files, 4637 tests green   exit 1, ONE birpc timeout
    //   forks 4   495s   330/330 files green                exit 1, ONE birpc timeout
    //   forks 6   434s   330/330 files green                exit 1, TWO birpc timeouts
    //
    // The number that mattered is the one that did NOT move: it fails at TWO
    // forks on eight cores. So this is not the fork count starving the main
    // process, and no fork count fixes it — the rule above is kept because it
    // is still right for a 2-vCPU runner, but on this machine the suite is
    // simply long enough that one `onTaskUpdate` eventually loses a 60s race
    // it cannot be given more time to win.
    //
    // So the exit code is corrected HERE, in the narrowest place available:
    // the run PASSED and EVERY unhandled error is that one birpc timeout. A
    // real unhandled rejection escaping the code under test carries a
    // different message, keeps the 1, and still fails the build — which is
    // what `dangerouslyIgnoreUnhandledErrors` would have thrown away, and is
    // why that flag was refused.
    const onlyRpcTimeouts = onlyHarnessTimeouts(reason, messages);
    const lines = [
      '',
      '='.repeat(72),
      'EXIT 1 WITH EVERY TEST GREEN — read this before rerunning.',
      '='.repeat(72),
      `Every test above passed. ${unhandledErrors.length} error(s) were raised OUTSIDE`,
      'any test, and vitest sets exit code 1 for those separately from the',
      'summary. Nothing in your branch failed an assertion.',
      '',
    ];
    if (rpcTimeout) {
      lines.push(
        'This one is the worker<->main RPC timing out (60s, not configurable):',
        'the main process serves module transforms, the reporters and every',
        'worker RPC, and under load it did not answer in time. It is a harness',
        'stall, not a product bug.',
        '',
        `  Forks in this run: ${MAX_FORKS} (of ${availableParallelism()} available cores)`,
        '  Do NOT rerun hoping for a different number, and do not change the',
        '  fork count: measured on cvl-ci, this fires at 2 forks on 8 cores as',
        '  readily as at 6. The exit code below is corrected for exactly this',
        '  case, so a run that says this is a run that passed.',
        '',
      );
    }
    for (const message of messages) lines.push(`  - ${message.split('\n')[0]}`);
    if (onlyRpcTimeouts) {
      lines.push(
        '',
        'EXIT CODE CORRECTED TO 0. Every test passed and every error above is',
        'the harness timeout, not your branch. This is the ONLY case corrected:',
        'one non-timeout unhandled error and the run still fails.',
      );
    }
    lines.push('='.repeat(72), '');
    process.stderr.write(lines.join('\n'));
    if (onlyRpcTimeouts) {
      // Last, and via `exit` rather than inline: vitest sets
      // `process.exitCode = 1` for unhandled errors AFTER the reporters run,
      // so assigning it here would be overwritten. This listener runs after
      // everything else.
      process.once('exit', () => {
        process.exitCode = 0;
      });
    }
  },
};

export default defineConfig({
  // Next.js rewrites apps/web/tsconfig.json (jsx: preserve) whenever the dev
  // server runs — pin the JSX transform here so tests are immune to that.
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      // MORE SPECIFIC FIRST: Vite matches string aliases by prefix, so the bare
      // '@convertlyft/db' entry below would otherwise swallow this subpath and
      // rewrite it to `index.ts/replay-retention`. CVL-204 — the retention
      // window is the one VALUE a `'use client'` component reads from this
      // package, and it has to come from the leaf rather than the barrel, which
      // re-exports `./driver` and would put `pg` in the browser bundle.
      '@convertlyft/db/replay-retention': fileURLToPath(
        new URL('./packages/db/src/replay-retention.ts', import.meta.url),
      ),
      // Same reason as replay-retention above, and the same "more specific
      // first" ordering: the mail modules are deliberately NOT on the package
      // barrel (packages/db/src/index.ts says why — nothing that imports
      // @convertlyft/db should drag a mail client with it), so they resolve
      // through their own subpath exports.
      '@convertlyft/db/transactional-email': fileURLToPath(
        new URL('./packages/db/src/transactional-email.ts', import.meta.url),
      ),
      '@convertlyft/db/verify-email-template': fileURLToPath(
        new URL('./packages/db/src/verify-email-template.ts', import.meta.url),
      ),
      // CVL-704: the reset mail's template, and the runtime flag its route reads (reset_mail_own_sender).
      '@convertlyft/db/reset-email-template': fileURLToPath(
        new URL('./packages/db/src/reset-email-template.ts', import.meta.url),
      ),
      '@convertlyft/db/runtime-flags': fileURLToPath(new URL('./packages/db/src/runtime-flags.ts', import.meta.url)),
      '@convertlyft/db/lifecycle-email-send': fileURLToPath(
        new URL('./packages/db/src/lifecycle-email-send.ts', import.meta.url),
      ),
      '@convertlyft/db/server-errors': fileURLToPath(
        new URL('./packages/db/src/server-errors.ts', import.meta.url),
      ),
      // The Shopify app's subpaths (apps/shopify imports these, never the barrel).
      '@convertlyft/db/driver': fileURLToPath(new URL('./packages/db/src/driver.ts', import.meta.url)),
      '@convertlyft/db/shopify-sessions': fileURLToPath(new URL('./packages/db/src/shopify-sessions.ts', import.meta.url)),
      '@convertlyft/db/shopify-install': fileURLToPath(new URL('./packages/db/src/shopify-install.ts', import.meta.url)),
      '@convertlyft/db/owner-words': fileURLToPath(new URL('./packages/db/src/owner-words.ts', import.meta.url)),
      '@convertlyft/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)),
      '@convertlyft/test-fixtures': fileURLToPath(new URL('./packages/test-fixtures/src/index.ts', import.meta.url)),
      '@convertlyft/tracker/replay': fileURLToPath(new URL('./packages/tracker/src/replay.ts', import.meta.url)),
      // `server-only` is a marker package: it resolves to an empty module under
      // Next's `react-server` condition (which route handlers get) and THROWS
      // under every other condition. These tests import route handlers
      // directly, so they need the same empty module Next gives them. The
      // guard still does its job where it matters — a client component
      // importing a server-only module fails `next build`.
      'server-only': fileURLToPath(new URL('./scripts/stubs/server-only.mjs', import.meta.url)),
      // `@/` WAS apps/web-w7's tsconfig path alias, and nothing else in this
      // repository ever used it (checked 2026-08-28: five files, all under
      // apps/web-w7). W7 was archived on 2026-08-29 and its tests no longer
      // run, so the alias went with it — see `.archive/web-w7/`.
    },
  },
  test: {
    environment: 'node',
    // Deletes live-service keys from a developer's shell before any test file
    // loads, so a local run is as hermetic as CI (CVL_TEST_LIVE=1 opts out).
    // CVL-452 S4: records each test file's repo reads into tests/fs-reads.json's records while CVL_FS_READS_DIR is set
    // (CI's test shards); unset, it wraps nothing.
    setupFiles: ['./scripts/test-setup/hermetic-env.ts', './scripts/test-setup/fs-reads.ts', './scripts/test-setup/react-roots.ts'],
    globalSetup: ['./scripts/test-setup/pglite-snapshot.ts', './scripts/test-setup/require-browser.ts'],
    include: [
      'apps/web/tests/**/*.test.ts',
      'apps/connect-server/tests/**/*.test.ts',
      'apps/mcp-server/tests/**/*.test.ts',
      'apps/shopify/tests/**/*.test.ts',
      // `apps/web-w7/tests/**` was here until 2026-08-29. W7 is archived at
      // `.archive/web-w7/` and its 106 suites are NOT re-included, because
      // unlike `.archive/web` below, nothing of W7 is served: its API surface
      // was a mirror GENERATED from the archived routes, never a source of
      // them. Checked before dropping them — the only live modules those tests
      // reached outside W7 are `packages/db/src/server-errors` (covered by
      // apps/{connect,mcp}-server/tests/server-error-capture.test.ts) and
      // `packages/tools` (covered by apps/mcp-server/tests/registry-drift).
      // The install-fault taxonomy they pinned is pinned again, against the
      // same server file, by apps/web/tests/install-logic.test.ts.
      'packages/tracker/tests/**/*.test.ts',
      'packages/stats/tests/**/*.test.ts',
      'packages/db/tests/**/*.test.ts',
      'packages/operator/tests/**/*.test.ts',
      'packages/convertlyft-cli/tests/**/*.test.ts',
      'scripts/tests/**/*.test.ts',
      // THE FOUR OPERATOR SUITES THE ARCHIVE MOVE LEFT DARK (2026-08-25).
      // They run IN PLACE: their helpers spin the archived API routes, which
      // still serve production, so the tests test what actually ships. Named
      // file by file — a glob over .archive would drag 300+ retired suites in.
      '.archive/web/tests/89-operator-runtime.test.ts',
      '.archive/web/tests/93-operator-binding.test.ts',
      '.archive/web/tests/236-agent-memory.test.ts',
      '.archive/web/tests/381-board-proposals-operator.test.ts',
      // K3 (2026-10-15): the report time zone write rides the archived PATCH /api/workspaces/[id],
      // which production serves; same in-place argument.
      '.archive/web/tests/k3-report-timezone.test.ts',
      // THE CREDENTIAL SUITES, un-darkened by Phase 2 (2026-08-27). Same
      // argument as the four above and the same in-place run: they drive the
      // archived `/api/tokens*` handlers, which are what production serves, and
      // Phase 2 changes who may reach them — `POST /api/tokens`,
      // `DELETE /api/tokens/[id]` and `tokens/device/approve` moved to `owner`,
      // and `tokens/device/deny` gained the workspace argument it never had.
      // Those are role changes on live routes with no test that could fail: the
      // archive move left every one of these files selectable by nothing, so
      // `npx vitest run <path>` answered "No test files found" rather than
      // running them. A permission change nobody can run a test against is a
      // permission change nobody can review.
      '.archive/web/tests/207-device-flow.test.ts',
      '.archive/web/tests/212-token-routes.test.ts',
      // CVL-388 S29: Check connection on Connect your AI.
      '.archive/web/tests/530-connection-check.test.ts',
      '.archive/web/tests/536-pinned-door-signin.test.ts',
      // THE PUBLISHED-ALLOWLIST GUARDS, un-darkened by Phase 2 (2026-08-27).
      // Same argument as the suites above. `POST /api/operator/run` moved off a
      // platform-wide env bearer onto a per-workspace PAT, which makes it the
      // SECOND credential-reachable write this product has ever had, and 386 is
      // the walk that fails when such a route is not in `PAT_WRITE_ROUTES` — the
      // list the capability manifest and llms.txt are generated from. 213 is its
      // reader half and had to learn that a write-only route is not its business.
      // Both are static walks over the route tree: no database, ~30ms together,
      // and they are the only things standing between a new credential-reachable
      // write and a document that does not mention it.
      '.archive/web/tests/213-pat-route-allowlist.test.ts',
      '.archive/web/tests/386-pat-write-routes.test.ts',
      // OPEN SIGNUP (Phase 2, 2026-08-27). Same in-place argument as the suites
      // above: `app/api/auth/*` is what production serves, and this slice
      // changes who may create an account, when a workspace comes into
      // existence, and what a cookie proves. Without a named entry here
      // `npx vitest run <path>` answers "No test files found", which is how the
      // credential suites above went dark through a whole permission change.
      '.archive/web/tests/430-open-signup.test.ts',
      // CVL-567: the free scan email's link to a free account (/api/auth/scan-account): a door that makes accounts.
      '.archive/web/tests/567-scan-account-link.test.ts',
      // MVP launch S6: a Shopify pixel sent the session COOKIE VALUE as the
      // session id and ingest opened a phantom session per visit. No ingest
      // suite was on this list, which is how that lived in production.
      '.archive/web/tests/432-ingest-session-id.test.ts',
      // The batch half of the same live route (CVL-356): array + gzip bodies,
      // per-event rate charge, body cap. Written in August, selectable by
      // nothing until the tracker-batching hardening named it here.
      '.archive/web/tests/414-ingest-batch.test.ts',
      // The spine, PR3 (2026-10-16): every ingest refusal and swallowed side path is counted.
      '.archive/web/tests/spine-ingest-signals.test.ts',
      // [removed when published: a note that named a real site or a private business detail]
      // route, count in no report, meter or daily-agent pick.
      '.archive/web/tests/ingest-canary-exclusion.test.ts',
      // AND THE TWO SUITES THAT ALREADY GUARDED THIS SURFACE AND COULD NOT RUN.
      // 29 covers signup/login/logout/reset end to end and 87 is the login GATE
      // itself — the check that decides whether a valid password earns a cookie.
      // Open signup removes `cvl_invited` from that gate's door list, which is
      // the single most dangerous line in this slice, and until now no runnable
      // test in the repository touched it.
      '.archive/web/tests/29-auth-routes.test.ts',
      '.archive/web/tests/87-login-gate.test.ts',
      // THE TRACKER SERVE ROUTE, un-darkened by the swaps security fix
      // (2026-08-28). Same in-place argument as the suites above: this handler
      // is what production serves at `/tracker.js`, and it is where a config
      // VALUE containing a dollar-backtick could splice raw tracker source into the baked
      // string literal. A one-character fix with no runnable test is a fix
      // nobody can review — `npx vitest run <path>` answered "No test files
      // found" for this file, through the whole of CVL-357.
      '.archive/web/tests/413-tracker-serve.test.ts',
      // THE MCP DOOR PRODUCTION SERVES (2026-09-01). `/api/mcp` is the archived
      // transport; measured live, it answered `no tool named cvl_ask` while the
      // chat ran a 28-tool catalogue in-process. The bridge that joins them is
      // pinned here, and the archived tool suite beside it so the published
      // list cannot move under a client again.
      '.archive/web/tests/353-mcp-tools.test.ts',
      // MCP/API backlog 45/46 (2026-10-10): the honesty envelope's comparison rules, pure functions.
      '.archive/web/tests/235-kpi-honesty.test.ts',
      '.archive/web/tests/331-explain-foreign-numbers.test.ts',
      '.archive/web/tests/510-behaviour-lane.test.ts',
      '.archive/web/tests/511-source-filter.test.ts',
      // CVL-388 S9: What to do on the production door (REST, POST mark, resource, prompt).
      '.archive/web/tests/514-what-to-do-door.test.ts',
      '.archive/web/tests/440-mcp-catalogue-bridge.test.ts',
      '.archive/web/tests/480-mcp-output-schema.test.ts',
      // Agent Surface S8: replay moment, funnel report and paths on the production door.
      '.archive/web/tests/490-agent-surface-s8.test.ts',
      // Agent Surface S7: cvl_heatmap's picture as an image block on the production door.
      '.archive/web/tests/493-agent-surface-s7.test.ts',
      // Agent Surface S10 (D14): the core set, ?features= / ?read_only=, search and the read runner.
      '.archive/web/tests/496-agent-surface-s10.test.ts',
      // CVL-388: the REST twins on the door production serves (apps/mcp-server/lib/rest.ts deleted), and the guard.
      '.archive/web/tests/543-rest-on-the-live-door.test.ts',
      // Agent Surface S15 (D16, P16, D30): /developers install links, the server card, server.json.
      '.archive/web/tests/497-agent-surface-s15.test.ts',
      '.archive/web/tests/498-agent-surface-s16.test.ts',
      // Agent Surface S11: SEO research on any domain, usage on request, the paid steps under seo:write.
      '.archive/web/tests/495-agent-surface-s11.test.ts',
      // Agent Surface S14 (D1, D4, D18): skills as MCP resources and /.well-known/skills/ from one pin; the consumer header.
      '.archive/web/tests/499-agent-surface-s14.test.ts',
      // MCP/API backlog 2026-10-10, lane DISCOVER: search ranking + compact answers, skills by tool/REST/prompt/docs, next hints.
      '.archive/web/tests/501-discover-search-skills.test.ts',
      '.archive/web/tests/502-discover-next-hints.test.ts',
      // The crawl-webhooks cron door's bearer check: byte lengths, not string lengths.
      '.archive/web/tests/500-crawl-webhooks-bearer.test.ts',
      // MCP/API backlog 2026-10-10 lane SHAPE: fields projection, ceiling refusal, scopes, unknown args, dates.
      '.archive/web/tests/510-mcpbl-shape.test.ts',
      '.archive/web/tests/502-shared-rate-limit.test.ts',
      '.archive/web/tests/503-ingest-origin.test.ts',
      // Backlog 72: ad-review crawler addresses and user agents never reach paid.
      '.archive/web/tests/505-ingest-adreview.test.ts',
      '.archive/web/tests/535-ingest-datacenter.test.ts', // R3: cloud/hosting addresses store nothing
      '.archive/web/tests/540-ingest-clean-visits.test.ts', // CVL-340 S3: is_visit + server labels
      '.archive/web/tests/541-attribution-api.test.ts', // CVL-340 S9: attribution + conversion-paths routes
      '.archive/web/tests/504-logout-ends-session.test.ts',
      '.archive/web/tests/470-prod-door-class-gate.test.ts',
      '.archive/web/tests/471-mcp-introduces-itself.test.ts',
      '.archive/web/tests/473-signin-current-spec.test.ts',
      '.archive/web/tests/474-no-account-door.test.ts',
      // Audit 2026-10-16: the account-token verifier every archived /api route
      // uses. Production serves it, so its audience check runs here in place.
      '.archive/web/tests/100-account-jwks.test.ts',
      '.archive/web/tests/441-ask-api-route.test.ts',
      '.archive/web/tests/442-tool-route.test.ts',
      // CVL-388 S0b-1 (QA-008): a tool fault on the REST door is audited and captured.
      '.archive/web/tests/542-tool-door-faults.test.ts',
      // CVL-388 S16: cvl_funnels_list and /api/funnels name the main funnel and Needs fixing.
      '.archive/web/tests/543-funnels-main-s16.test.ts',
      '.archive/web/tests/450-invite-join.test.ts',
      // Backwards window + llms-full.txt naming the live surface (2026-10-06).
      '.archive/web/tests/461-window-backwards-and-llms-full.test.ts',
      // CVL-388 S9-3-1: a served changelog entry is never edited (pinned by hash).
      '.archive/web/tests/changelog-served-pins.test.ts',
      // Agent Surface S12 — REST hygiene (problem+json, 400 not 409, WWW-Authenticate,
      // RateLimit headers, plain dates), ETag + /openapi.json (491 is the CI gate
      // against capabilities.json) and Idempotency-Key on POST /api/crawl.
      '.archive/web/tests/490-rest-hygiene.test.ts',
      '.archive/web/tests/491-etag-and-openapi.test.ts',
      '.archive/web/tests/492-crawl-idempotency.test.ts',
      // MCP/API backlog 2026-10-10, lane ACCESS: scopes, preview token, spend, public limits, webhooks, annotations.
      '.archive/web/tests/510-mcpbl-access.test.ts',
      '.archive/web/tests/534-openapi-no-credits-v2.test.ts',
      // Owner decision Q6-A (backlog 56): the board's window and its not-yours-to-fix section.
      '.archive/web/tests/520-board-window-owners.test.ts',
      // TASK 17 (docs/design/errors-room-2026-09-25.md §14 "Stacks with source"). The
      // symbolicator itself moved to `packages/db/src/symbolicate.ts` (covered by
      // `packages/db/tests/symbolicate.test.ts`); this suite is what already existed against
      // a REAL esbuild-generated map and is worth keeping — it was never runnable before now.
      '.archive/web/tests/14-symbolicate.test.ts',
      // TASK 4 (docs/design/errors-room-2026-09-25.md §5.1, §14) — ingest v2. The archived
      // `/api/ingest` is what every customer's tag posts to, and this is the one suite that drives
      // an error through it: all three kinds grouped, own visits kept out, a hostile payload
      // stored rather than crashing the route. It could not run before now.
      '.archive/web/tests/64-issue-title-injection.test.ts',
      // TASK 7 (docs/design/errors-room-2026-09-25.md §14 "Reads", plan correction C11). The
      // archived errors report, board and MCP tools read `packages/db/src/errors.ts`, which moved
      // off read-time regrouping onto the fingerprint ingest stores. This is the report's own
      // suite: it went red against ingest v2 while nothing could run it. 58 (the action board)
      // stays out: six of its tests fail on master for a reason unrelated to errors — migration
      // 0113 made `board_items.title` required and `setBoardStatus` inserts none.
      '.archive/web/tests/47-errors-report.test.ts',
      // TASK 15 (docs/design/errors-room-2026-09-25.md §11, §14). 15 is the upload + symbolicate
      // round-trip against a real esbuild map: Task 17 changed its call site (the 1-based column)
      // without ever running it. 460 drives the production MCP door — the archived transport plus
      // the catalogue bridge — for `cvl_error_brief`, `cvl_error_fix_shipped` (`issues:write` and the
      // per-call seat re-check) and the archived `cvl_issue_detail`'s stored kind / owner / status.
      '.archive/web/tests/15-sourcemaps.test.ts',
      '.archive/web/tests/460-error-doors-mcp.test.ts',
      // Agent Surface S4 (D22 / P7): an expired token is refused on REST and the production MCP
      // door with `token_expired` and a renewal link.
      '.archive/web/tests/472-token-expired-refusal.test.ts',
      // CRON-HEALTH (2026-10-06). The workflow had failed every day since at least
      // 2026-09-21 and the three suites that pin it were selectable by nothing: they test
      // `.github/workflows/cron-health.yml` and `scripts/ci/cron-drift.mjs`, which are
      // live, not the archived app. 317 and 343 are file reads and a pure function;
      // 307 lifts the sweep-liveness SQL out of the workflow and runs it on pglite.
      '.archive/web/tests/307-job-run-marker.test.ts',
      '.archive/web/tests/317-cron-health-fails-loud.test.ts',
      '.archive/web/tests/343-cron-drift.test.ts',
      // cvl_check_claim (backlog 80-84). These five pinned the pure checker and the
      // tool but were selectable by nothing; mcpbl-check-claim adds the backlog cases.
      '.archive/web/tests/332-check-claim-composite.test.ts',
      '.archive/web/tests/338-check-claim-figure-binding.test.ts',
      '.archive/web/tests/342-check-claim-display-unit.test.ts',
      '.archive/web/tests/368-check-claim.test.ts',
      '.archive/web/tests/369-check-claim-tool.test.ts',
      '.archive/web/tests/mcpbl-check-claim.test.ts',
      // Blind eval 2026-10-13: true multi-figure sentences refused, paragraph mode.
      '.archive/web/tests/531-check-claim-blind-eval.test.ts',
      '.archive/web/tests/532-tool-search-blind-eval.test.ts',
      // CVL-388 S20 (from #874): errors that are really yours.
      '.archive/web/tests/541-errors-really-yours.test.ts',
      '.archive/web/tests/mcpbl-receipts-every-read.test.ts',
      // Owner decision 2026-10-11: a stage nothing maps to, or never stamped, reads
      // "not set up" (null count + reason) on the funnel report and the funnel view.
      '.archive/web/tests/402-unreachable-not-leakiest.test.ts',
      '.archive/web/tests/405-never-stamped-copy.test.ts',
      // ...and a customer's first real session posts `tag_installed` (dogfood Loyalty).
      '.archive/web/tests/513-tag-installed-ingest.test.ts',
      // A8 (2026-10-11): cron-health's "master CI is green" step passed on an HTTP 403;
      // 311 pins master-green.mjs and the step, and was selectable by nothing.
      '.archive/web/tests/311-ci-gate-alarm.test.ts',
      // H6 (SPEED-SCALE-BUILD): the role matrix over every served archived route.
      '.archive/web/tests/h6-role-matrix.test.ts',
      // H10: Turnstile on sign-up, reset and repeated failed logins.
      '.archive/web/tests/h10-turnstile.test.ts',
      // A1 (SPEED-SCALE-BUILD): the ingest-path suites the B slices need, dark since the
      // archive move. Dedup (04) and sessionization (12) had no CI coverage. Pinned by
      // scripts/tests/a1-ingest-suites-selected.test.ts.
      '.archive/web/tests/01-ingest-pageview.test.ts',
      '.archive/web/tests/04-duplicate-replay.test.ts',
      '.archive/web/tests/07-poll-fallback.test.ts',
      '.archive/web/tests/10-ingest-cors.test.ts',
      '.archive/web/tests/12-sessions.test.ts',
      '.archive/web/tests/24-session-utm-attribution.test.ts',
      '.archive/web/tests/25-first-touch-attribution.test.ts',
      '.archive/web/tests/28-ingest-defense.test.ts',
      '.archive/web/tests/113-attribution-inheritance.test.ts',
      '.archive/web/tests/411-ingest-kill-switch.test.ts',
      '.archive/web/tests/86-event-bus-transport.test.ts',
      // 6.2 golden ingest corpus (SPEED-SCALE-BUILD B3-B5): stored state must stay byte-identical.
      '.archive/web/tests/golden-ingest-corpus.test.ts',
      // B3: no NOTIFY from ingest; the live stream polls the stored events.
      '.archive/web/tests/b3-notify-off.test.ts',
      // B4: per-request reads (key, funnel, mappings, session entry) happen once.
      '.archive/web/tests/b4-key-once.test.ts',
      // B5: one session write per session per request.
      '.archive/web/tests/b5-session-once.test.ts',
      // CVL-388 S6-1: cvl_kpi refuses a window too large to count in time, never a 500.
      '.archive/web/tests/kpi-window-too-large.test.ts',
      '.archive/web/tests/**/*.test.ts', // CVL-388 test-infra: a named list let new files go dark (test-collection.test.ts)
    ],
    exclude: [...configDefaults.exclude, ...QUARANTINE, ...RETIRED],
    // pglite boots a real Postgres (WASM) — about two seconds of init plus
    // migrations, now paid once per fork rather than per test, hence the
    // generous timeouts as well as the fork cap.
    // CVL-452 S6: --shard cuts equal TIME by each file's recorded duration (tests/durations.json), not equal counts.
    sequence: { sequencer: DurationSequencer },
    pool: 'forks',
    maxWorkers: MAX_FORKS,
    // Naming `reporters` at all turns OFF vitest's own defaulting, and its
    // default includes the github-actions reporter (the thing that annotates a
    // failing line in the PR diff) whenever GITHUB_ACTIONS=true. Re-add it
    // here or the workflow silently loses its annotations.
    // `dot` on CI, not `default`: the default reporter emits an onTaskUpdate RPC
    // per TEST and dot emits one per FILE, which is less traffic across the very
    // channel whose 60s timeout produces the green-exit-1 failure above. That
    // choice used to live in ci.yml as `--reporter=dot --reporter=github-actions`
    // — and a CLI `--reporter` REPLACES this array rather than adding to it, so
    // it silently dropped `explainGreenFailure`, the reporter written for this
    // exact failure. Measured on run 32291383397, which exited 1 with no test
    // annotated: `grep -c "EXIT 1 WITH EVERY TEST GREEN"` -> 0. The explanation
    // was switched off in the only place it matters. Reporters are chosen HERE
    // now; ci.yml passes fork count and nothing else.
    reporters:
      process.env.GITHUB_ACTIONS === 'true'
        ? ['dot', 'github-actions', explainGreenFailure]
        : ['default', explainGreenFailure],
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
