// THE ONE SERVICE REGISTRY (CVL-372 S2, ops-health epic).
//
// Everything Convertlyft runs or calls, in one list: what it is, where it runs, what it depends on,
// how its health is measured, and the first thing to do when it breaks. The job registry
// (job-registry.mjs) stays the list of scheduled jobs; this list names the hosts those jobs run on
// and everything else around them. Readers: the admin Health tab and /api/health (CVL-372 S4/S5).
//
// Held equal to the code by scripts/tests/service-registry.test.ts: every apps/* folder, every job
// host, and every outside API host the runtime code calls must be an entry here, and every host an
// entry claims must still be called. Plain JavaScript with no imports, like the job registry, so bare
// `node` and esbuild can both read it.
//
// `health.signal` is how a reader measures the entry. Kinds (SIGNALS):
//   http:<url>        GET the URL; 2xx = pass.
//   jobs:<host>       the job registry's jobs on that host (job_runs / pg_cron markers).
//   job:<name>        one job's marker.
//   ingest            events reaching events_v2 (the ingest_stopped rule + ingest-canary).
//   rollup            the rollup's lag (rollup_lag / rollup_stuck_building).
//   vendor_calls:<v>  that vendor's recent answers in vendor_calls (401/403 = provider_key_failing).
//   email_log         Resend's delivery events (email_log, bounces and complaints).
//   platform_errors:<service>  errors that service reported in platform_errors.
//                     Measured 2026-10-16: services are `web` (every Vercel function: site API, connect,
//                     MCP, admin) and `job:<name>`; connect and admin are not told apart yet.
//   db                a query answers (the database itself).
//   none              NOT MEASURED YET. Shown as "not measured", never as healthy.

export const SIGNALS = Object.freeze([
  'http', 'jobs', 'job', 'ingest', 'rollup', 'vendor_calls', 'email_log', 'platform_errors', 'db', 'none',
]);

/**
 * @param {string} id
 * @param {{ name: string, kind: 'app'|'jobs'|'data'|'platform'|'vendor', where: string, repo?: string,
 *   hosts?: string[], live?: boolean, dependsOn?: string[], check: string, signal: string, runbook: string }} o
 */
const s = (id, o) =>
  Object.freeze({
    id,
    name: o.name,
    kind: o.kind,
    where: o.where,
    ...(o.repo ? { repo: o.repo } : {}),
    ...(o.hosts ? { hosts: Object.freeze([...o.hosts]) } : {}),
    live: o.live ?? true,
    dependsOn: Object.freeze([...(o.dependsOn ?? [])]),
    health: Object.freeze({ check: o.check, signal: o.signal }),
    runbook: o.runbook,
  });

export const SERVICE_REGISTRY = Object.freeze([
  // ── What people use. One Vercel project (staging/vercel.json, region fra1) serves all of it. ──
  s('web', {
    name: 'Site and dashboard', kind: 'app', where: 'Vercel: convertlyft.example, /app', repo: 'apps/web',
    dependsOn: ['vercel', 'api', 'supabase-auth'],
    check: 'The home page answers 200.', signal: 'http:https://convertlyft.example/',
    runbook: 'Vercel dashboard → Deployments: if the newest deploy is the cause, Instant Rollback to the one before.',
  }),
  s('api', {
    name: 'Dashboard API', kind: 'app', where: 'Vercel: staging/api functions', dependsOn: ['vercel', 'supabase-db'],
    check: 'Errors the API reports in platform_errors, and the API audit error rate.', signal: 'platform_errors:web',
    runbook: 'Admin → Errors & API: read the newest fingerprint and the route; roll back on Vercel if it started with a deploy.',
  }),
  s('ingest', {
    name: 'Tracker and event intake', kind: 'app', where: 'Vercel: /k/:k/tracker.js and the collect route',
    dependsOn: ['vercel', 'supabase-db'],
    check: 'Events keep arriving from sites; the demo-site-12 writes and reads one every 5 minutes.', signal: 'ingest',
    runbook: 'Admin → Ingestion: if every site went quiet at once it is ours (check the last deploy); if one site, its tag.',
  }),
  s('connect', {
    name: 'Accounts, billing and connections', kind: 'app', where: 'Vercel: /connect (bundled by scripts/build-staging.mjs)',
    repo: 'apps/connect-server', dependsOn: ['vercel', 'supabase-db', 'stripe', 'pipedream', 'github', 'google'],
    check: 'Errors connect reports in platform_errors.', signal: 'platform_errors:web',
    runbook: 'Admin → Errors & API filtered to connect; a vendor 401/403 shows on the Alerts tab as a failing key.',
  }),
  s('mcp', {
    name: 'MCP server and public API', kind: 'app', where: 'Vercel: mcp.convertlyft.example, /mcp', repo: 'apps/mcp-server',
    dependsOn: ['vercel', 'supabase-db', 'openrouter'],
    check: 'The server card answers 200.', signal: 'http:https://mcp.convertlyft.example/.well-known/mcp/server-card.json',
    runbook: 'Admin → Ask & MCP for failing tools; a deploy that broke it rolls back on Vercel.',
  }),
  s('admin', {
    name: 'Admin portal', kind: 'app', where: 'Vercel: admin.convertlyft.example', dependsOn: ['vercel', 'supabase-db', 'supabase-auth'],
    check: 'Admin refusals and admin route errors.', signal: 'platform_errors:web',
    runbook: 'If sign-in fails, check Google sign-in and TOTP; the Audit log tab shows refused requests.',
  }),
  s('shopify-app', {
    name: 'Shopify app', kind: 'app', where: 'Not deployed yet (epic:shopify-app)', repo: 'apps/shopify', live: false,
    dependsOn: ['supabase-db'],
    check: 'Nothing to measure until it is deployed.', signal: 'none',
    runbook: 'Not live. Add a health signal in the same PR that deploys it.',
  }),

  // ── Where the scheduled jobs run (job-registry.mjs). ──
  s('railway-crons', {
    name: 'Railway cron services', kind: 'jobs', where: 'Railway project Convertlyft (scripts/railway-fleet.mjs)',
    dependsOn: ['railway', 'supabase-db'],
    check: "Each job's run marker inside its window (job_missed, job_failing).", signal: 'jobs:railway',
    runbook: 'Admin → Alerts names the job; Railway → that service → the latest run log. A failed BUILD with the old deploy still running is no outage.',
  }),
  s('vercel-crons', {
    name: 'Vercel crons', kind: 'jobs', where: 'staging/vercel.json crons', dependsOn: ['vercel', 'supabase-db'],
    check: "Each job's run marker inside its window.", signal: 'jobs:vercel',
    runbook: 'Vercel → the project → Logs filtered to the cron path. The ops alerter is one of these: if it stops, nothing pages.',
  }),
  s('pg-cron', {
    name: 'Database jobs (pg_cron)', kind: 'jobs', where: 'Supabase pg_cron', dependsOn: ['supabase-db'],
    check: 'cron.job_run_details through ops_cron_job_runs().', signal: 'jobs:pg_cron',
    runbook: 'Supabase SQL: select * from cron.job_run_details order by start_time desc limit 20.',
  }),
  s('ops-vps', {
    name: 'Ops box (Mautic and its sync)', kind: 'jobs', where: 'ops-vps crontab (scripts/ops-vps/run-cron.sh)',
    dependsOn: ['supabase-db'],
    check: 'The mautic-sync run marker.', signal: 'jobs:ops-vps',
    runbook: 'SSH to the ops box; check the crontab line and /var/log for run-cron.sh mautic-sync.',
  }),
  // [removed when published: a note that named a real site or a private business detail]
  s('cva-relay', {
    name: 'Alert relay (pages to Kaneo CVA)', kind: 'app', where: 'ops-vps systemd cvl-alerts-relay (scripts/ops-vps/cvl-alerts-relay.mjs)',
    dependsOn: ['ops-vps'],
    check: 'The relay health path answers 200 through Caddy.', signal: 'http:https://tasks.ops.example/hooks/cvl-alerts/health',
    runbook: 'SSH to the ops box: systemctl status cvl-alerts-relay; journalctl -u cvl-alerts-relay -n 50. Telegram keeps working without it (pages just lose their CVA link).',
  }),

  // ── Data. ──
  s('supabase-db', {
    name: 'Database', kind: 'data', where: 'Supabase project convertlyft (Postgres)', dependsOn: [],
    check: 'A query answers.', signal: 'db',
    runbook: 'Supabase dashboard → project health and Postgres logs; a statement timeout names the slow query.',
  }),
  s('supabase-auth', {
    name: 'Sign-in', kind: 'data', where: 'Supabase Auth (GoTrue)', dependsOn: ['supabase-db'],
    check: 'Not measured directly yet; sign-in failures show as admin and API errors.', signal: 'none',
    runbook: 'Supabase dashboard → Auth logs.',
  }),
  s('rollups', {
    name: 'Report rollups', kind: 'data', where: 'rollup job (Railway) into rollup_* tables', dependsOn: ['railway-crons', 'supabase-db'],
    check: 'Rollup lag under 900 s; no site stuck building.', signal: 'rollup',
    runbook: 'Admin → Alerts → Rollup behind; the rollup service log on Railway names the slow site.',
  }),

  // ── Platforms we deploy on. ──
  s('vercel', {
    name: 'Vercel', kind: 'platform', where: 'Hosting for the site, API, connect, MCP and admin', hosts: ['api.vercel.com'],
    check: 'Measured through the apps it hosts.', signal: 'http:https://convertlyft.example/',
    runbook: 'vercel-status.com; roll back the last deploy if it started with one.',
  }),
  s('railway', {
    name: 'Railway', kind: 'platform', where: 'Hosting for the cron services and the SEO crawler',
    check: 'Measured through the jobs it runs.', signal: 'jobs:railway',
    runbook: 'status.railway.com. A build error (no start command, builder crash) leaves the old deploy running; redeploy once Railway is well.',
  }),
  // No hosts: the runtime reaches the crawler through SEO_SPIDER_BASE_URL. CVL-462 F06 moved its last literal (the free
  // scan's stream) behind our own origin; the marketing page's scan start is not runtime code.
  s('seo-spider', {
    name: 'SEO crawler', kind: 'platform', where: 'Railway: site-crawler-production',
    dependsOn: ['railway'],
    check: 'Crawl webhooks keep arriving (the crawl-webhooks job).', signal: 'job:crawl-webhooks',
    runbook: 'Railway → site-crawler → logs; a crawl stuck in running shows on the Jobs & crawls tab.',
  }),
  s('cloudflare', {
    name: 'Cloudflare Turnstile', kind: 'vendor', where: 'Sign-up and reset challenge', hosts: ['challenges.cloudflare.com'],
    check: 'Not measured yet.', signal: 'none',
    runbook: 'cloudflarestatus.com; if the challenge will not load, sign-up is blocked.',
  }),

  // ── Outside services the runtime code calls (its hosts, from the code). ──
  s('openrouter', {
    name: 'OpenRouter (AI models)', kind: 'vendor', where: 'Ask, briefs, insights', hosts: ['openrouter.ai'],
    check: 'Recent answers in vendor_calls; a 401/403 is a failing key.', signal: 'vendor_calls:openrouter',
    runbook: 'Admin → Metering for spend; a 401/402 usually means the key or credit ran out.',
  }),
  s('dataforseo', {
    name: 'DataForSEO', kind: 'vendor', where: 'Rank tracking, keyword and SERP data', hosts: ['api.dataforseo.com'],
    check: 'Recent answers in vendor_calls.', signal: 'vendor_calls:dataforseo',
    runbook: 'Check the DataForSEO balance; rank-cron fails loudly when it runs out.',
  }),
  s('typesafe', {
    name: 'Typesafe (second-opinion check)', kind: 'vendor', where: 'Jev error verdicts (apps/connect-server/lib/jev.ts)', hosts: ['api.typesafe.ai'],
    check: 'Recent answers in vendor_calls.', signal: 'vendor_calls:typesafe',
    runbook: 'If it fails, error verdicts wait; the watch sweep logs "jev failed".',
  }),
  s('resend', {
    name: 'Resend (email)', kind: 'vendor', where: 'Digests, lifecycle and account email', hosts: ['api.resend.com'],
    check: 'Delivery, bounce and complaint events in email_log.', signal: 'email_log',
    runbook: 'Admin → Email; resend.com status; a bounce spike usually means one bad address list.',
  }),
  s('stripe', {
    name: 'Stripe (billing)', kind: 'vendor', where: 'Checkout, plans, credits', hosts: ['api.stripe.com'],
    check: 'Billing errors in platform_errors.', signal: 'platform_errors:web',
    runbook: 'Stripe dashboard → Developers → Events and webhook deliveries.',
  }),
  s('telegram', {
    name: 'Telegram (alerts)', kind: 'vendor', where: 'Ops alerts and workspace alerts', hosts: ['api.telegram.org'],
    check: 'Not measured yet: a failed send is only in the sender log.', signal: 'none',
    runbook: 'If alerts stop arriving, check ops_alert_fires.delivery for not_connected or failed.',
  }),
  s('pipedream', {
    name: 'Pipedream (connections)', kind: 'vendor', where: "Owners' channel connections", hosts: ['api.pipedream.com'],
    check: 'Connect errors in platform_errors.', signal: 'platform_errors:web',
    runbook: 'Pipedream status; reconnecting an account fixes a single expired one.',
  }),
  s('github', {
    name: 'GitHub (owner repositories)', kind: 'vendor', where: 'GitHub App: repository access and fixes', hosts: ['api.github.com'],
    check: 'Connect errors in platform_errors.', signal: 'platform_errors:web',
    runbook: 'githubstatus.com; a 401 means the app installation was removed or its key rotated.',
  }),
  s('google', {
    name: 'Google (Search Console, Analytics, Ads, Business Profile, sign-in)', kind: 'vendor', where: 'Connections and Google sign-in',
    hosts: [
      'www.googleapis.com', 'oauth2.googleapis.com', 'openidconnect.googleapis.com', 'analyticsadmin.googleapis.com',
      'analyticsdata.googleapis.com', 'googleads.googleapis.com', 'mybusinessaccountmanagement.googleapis.com',
      'mybusinessbusinessinformation.googleapis.com', 'businessprofileperformance.googleapis.com',
    ],
    check: 'The gsc-capture job and connect errors.', signal: 'job:gsc-capture',
    runbook: 'A revoked or expired Google token shows per workspace; the owner reconnects.',
  }),
  s('microsoft-ads', {
    name: 'Microsoft Advertising', kind: 'vendor', where: 'Ads connection', hosts: ['partner.api.bingads.microsoft.com', 'login.microsoftonline.com'],
    check: 'Not measured yet.', signal: 'none',
    runbook: 'Reconnect the account; Microsoft tokens expire after inactivity.',
  }),
  s('meta-ads', {
    name: 'Meta (ads MCP)', kind: 'vendor', where: 'Ads connection', hosts: ['mcp.facebook.com'],
    check: 'Not measured yet.', signal: 'none',
    runbook: 'Reconnect the account; check Meta platform status.',
  }),
  s('slack', {
    name: 'Slack (alert destination)', kind: 'vendor', where: "Owners' alert destinations", hosts: ['slack.com'],
    check: 'Not measured yet.', signal: 'none',
    runbook: 'A failed destination send stays queued for the next sweep; the owner reconnects Slack.',
  }),
]);

/** @param {string} id */
export function serviceById(id) {
  return SERVICE_REGISTRY.find((e) => e.id === id);
}
