/**
 * CVL-87 — the contract canary's entry point.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Or from CI (see .github/workflows/cron-health.yml), which is where it runs
 * today: the same daily cadence and the same owner-email failure channel as
 * the pg_cron health check, because a second alerting channel is a second
 * thing to forget.
 *
 * Exits non-zero on ANY drift, so the runner's own failure IS the page.
 * vite-node rather than bare node, for the same reason digest-cron uses it:
 * the libraries are TypeScript with extensionless relative imports.
 */
// ponytail: apps/web archived 2026-08-20; repoint when the new site lands
import { canaryReport } from '../.archive/web/lib/canary-runner';
import { criticalProbes, runCanary } from '../.archive/web/lib/contract-canary';

// Every decision — which lines to print, what the summary says, whether this
// run failed — belongs to lib/canary-runner, where tests can reach it. A
// top-level-await script cannot be imported, so anything decided HERE is
// decided where nothing asserts it: deleting the CI-fatal branch used to leave
// the whole suite green, which is the failure CVL-87 is a case study in. This
// file stays glue.
const report = canaryReport(await runCanary(await criticalProbes()), process.env);
for (const line of report.lines) {
  (line.stream === 'error' ? console.error : console.warn)(line.text);
}
console.log(report.summary);
if (report.exitCode !== 0) process.exit(report.exitCode);
