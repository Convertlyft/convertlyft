/*
 * No shebang. It is invoked as `node scripts/master-red-verdict.mjs` and never
 * executed directly, and a `#!` line whose newline git had normalised to CRLF
 * made this file unimportable from a test — `SyntaxError: Invalid or unexpected
 * token` at the import, while `node` itself loaded it perfectly happily.
 */
/**
 * CVL-258 — tell "master is red" apart from "this account was issued no runner".
 *
 * On 2026-08-18 the `master-red` alarm fired six times between 22:13:05Z and
 * 22:36:36Z and master was not red in any of them. Every upstream run it
 * reacted to had `runner_name: ""` and `steps: []` — created, never executed,
 * dead in three seconds. GitHub reports that as `conclusion: failure`, which is
 * the one field `master-red.yml` reads, so the alarm could not see the
 * difference. The merge desk bisected two phantoms against a real green, named
 * an innocent commit, and froze merging across four lanes.
 *
 * The `workflow_run` event payload carries no `runner_name` and no `steps`, so
 * the distinction is not available where the alarm currently looks. It costs
 * exactly one API read — `actions/runs/{id}/jobs`, covered by the default
 * `GITHUB_TOKEN` with `actions: read`, no new secret.
 *
 * IT STILL EXITS NON-ZERO EITHER WAY, and that is deliberate. "Master has no
 * verdict" is not a green. What changes is the sentence, because the two cases
 * have opposite next actions: bisect the diff, or go and look at the account's
 * Actions spending limit. An alarm that narrows a diagnosis is worth more than
 * one that is merely loud; an alarm that goes quiet on an unknown is worth
 * less than nothing.
 *
 * FAIL SAFE, NOT FAIL SILENT. Anything unexpected — the read errored, the body
 * is not JSON, there are no jobs, a job is missing the fields — falls back to
 * today's "master is red" message. The only input that may downgrade a red to
 * "no verdict" is a positive, complete observation that every job ran nothing.
 * Getting that backwards would silence the real alarm using the failure of the
 * check that was added to sharpen it.
 *
 * Usage: the jobs JSON arrives on stdin.
 *   gh api repos/$R/actions/runs/$ID/jobs | node scripts/master-red-verdict.mjs
 */

/**
 * @param {unknown} payload the parsed `actions/runs/{id}/jobs` body, or null
 *   when the read failed or produced no JSON at all.
 * @returns {{ verdict: 'no_verdict' | 'red', reason: string }}
 */
export function classifyRun(payload) {
  const jobs =
    payload && typeof payload === 'object' && Array.isArray(/** @type {any} */ (payload).jobs)
      ? /** @type {any[]} */ (/** @type {any} */ (payload).jobs)
      : null;

  // No jobs array, or an empty one. An empty `jobs` is genuinely ambiguous —
  // it is what a run that never started looks like AND what a malformed or
  // truncated read looks like — so it takes the safe branch and reports the
  // red. A false "master is red" costs a look; a false "no verdict" costs the
  // alarm.
  if (jobs === null || jobs.length === 0) {
    return { verdict: 'red', reason: 'no jobs could be read for this run' };
  }

  const neverStarted = jobs.every(
    (job) =>
      job !== null &&
      typeof job === 'object' &&
      // `steps` ABSENT is not `steps` EMPTY. An absent key is a shape we did
      // not measure, and only a measured empty array is evidence.
      Array.isArray(job.steps) &&
      job.steps.length === 0 &&
      typeof job.runner_name === 'string' &&
      job.runner_name === '',
  );

  return neverStarted
    ? { verdict: 'no_verdict', reason: `${jobs.length} job(s), every one with no runner and no steps` }
    : { verdict: 'red', reason: 'at least one job was issued a runner and ran steps' };
}

/**
 * CVL-388 (Orchestrator, 2026-10-19): a CANCELLED master run is quiet only when a NEWER master push run exists —
 * the run was superseded on purpose (cancel-in-progress, or cancelled by hand to save capacity). A cancel with
 * nothing newer (a dead runner, a stuck job) still alarms. Fail safe, like classifyRun: anything unexpected in the
 * runs read — not JSON, no workflow_runs, missing fields — is "not superseded", and the alarm fires.
 *
 * @param {string} conclusion the upstream run's conclusion
 * @param {number} runNumber the upstream run's run_number
 * @param {unknown} payload the parsed `actions/workflows/{id}/runs?branch=master&event=push` body, or null
 * @returns {number | null} the newer run's number, or null when it is not superseded
 */
export function supersededBy(conclusion, runNumber, payload, createdAt) {
  if (conclusion !== 'cancelled' || !Number.isInteger(runNumber)) return null;
  const runs = payload && typeof payload === 'object' && Array.isArray(/** @type {any} */ (payload).workflow_runs)
    ? /** @type {any[]} */ (/** @type {any} */ (payload).workflow_runs)
    : null;
  if (runs === null) return null;
  const push = (r) => r && typeof r === 'object' && Number.isInteger(r.run_number) && r.head_branch === 'master' && r.event === 'push';
  const newer = runs.find((r) => push(r) && r.run_number > runNumber);
  if (newer) return newer.run_number;
  // CVL-452 S1 (batched master, one group): a hand RE-RUN of an older run joins the group and takes this run's pending
  // slot. It keeps its old number, so "newer" is when it started: a re-run (attempt > 1) started after this run was made.
  const at = Date.parse(createdAt ?? '');
  const rerun = Number.isFinite(at) && runs.find((r) => push(r) && r.run_number !== runNumber && Number(r.run_attempt) > 1 && Date.parse(r.run_started_at ?? '') > at);
  return rerun ? rerun.run_number : null;
}

/** The line the alarm prints. Separated from the classifier so a test can read
 *  the words without running a process. */
export function messageFor(verdict, ctx) {
  const where = `master run #${ctx.runNumber} (${ctx.headSha}) — ${ctx.htmlUrl}`;
  return verdict === 'no_verdict'
    ? `::error::no runner was issued for ${where}. Every job has zero steps and an empty runner name, so nothing was ever compiled — this is an Actions quota or an account-side outage, NOT a code failure. Master's verdict is UNKNOWN, not red. Do not bisect this; check the account's Actions spending limit.`
    : `::error::master run #${ctx.runNumber} (${ctx.headSha}) ${ctx.conclusion} — ${ctx.htmlUrl}`;
}

// Reading stdin and exiting is main-only, so importing this file in a test
// neither blocks on a pipe nor kills the test process.
if (import.meta.url === `file://${process.argv[1]}`.replace(/\\/g, '/') || process.env.CVL_MASTER_RED_MAIN === '1') {
  // A cancelled run superseded by a newer master push is not red: say so and exit 0 (supersededBy above).
  if (process.env.CVL_CONCLUSION === 'cancelled' && process.env.CVL_RUNS_FILE) {
    let runs = null;
    try {
      const { readFileSync } = await import('node:fs');
      runs = JSON.parse(readFileSync(process.env.CVL_RUNS_FILE, 'utf8'));
    } catch {
      runs = null; // unreadable: not superseded, the alarm fires below
    }
    const by = supersededBy('cancelled', Number(process.env.CVL_RUN_NUMBER), runs, process.env.CVL_CREATED_AT);
    if (by !== null) {
      console.log(`::notice::master run #${process.env.CVL_RUN_NUMBER} (${process.env.CVL_HEAD_SHA ?? '?'}) was cancelled and superseded by run #${by}, a newer master push — not red.`);
      process.exit(0);
    }
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let payload = null;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    payload = null; // falls through to the red branch, by design
  }
  const { verdict, reason } = classifyRun(payload);
  console.log(
    messageFor(verdict, {
      runNumber: process.env.CVL_RUN_NUMBER ?? '?',
      headSha: process.env.CVL_HEAD_SHA ?? '?',
      htmlUrl: process.env.CVL_HTML_URL ?? '?',
      conclusion: process.env.CVL_CONCLUSION ?? 'failure',
    }),
  );
  console.log(`::notice::verdict=${verdict} — ${reason}`);
  // Non-zero in BOTH branches. This narrows a diagnosis; it does not silence
  // an alarm.
  process.exit(1);
}
