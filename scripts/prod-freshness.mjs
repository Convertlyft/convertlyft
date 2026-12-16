import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * CVL-317 — is production actually running what master says it is?
 *
 * WHAT WENT WRONG. `deploy-prod` ran twice inside six minutes on 2026-08-19 and
 * both reported `conclusion: success`. Production moved on neither — every step
 * that does anything was `skipped`, and the job was green. At the same instant
 * the served `tracker.js` was byte-identical to the artifact at the commit
 * BEFORE CVL-305, while master had taken five merges since.
 *
 * THIS IS NOT `#180`'s BUG. That one is the tip guard starving at this merge
 * rate; the diagnosis is right and the fix is in flight. This is the half that
 * survives it: **a run that deploys nothing still reports green**, so the day
 * deploys stop for a different reason, the signal is identical to the day
 * everything worked. The answer is not to fail the individual run — a
 * superseded sha is normal operation, and an alarm that fires on normal
 * operation is an alarm nobody reads. The answer is that something has to watch
 * whether production is MOVING.
 *
 * IT COMPARES AN ARTIFACT, NEVER A CLAIMED SHA. `vercel inspect --json` returns
 * an empty `meta` for CLI deploys — there is no git metadata to read, which is
 * why this board's standing rule is "verify by behaviour, never by claiming
 * prod SHA == HEAD". `apps/web/public/tracker.js` is committed and served
 * verbatim at `/tracker.js`, so hashing both sides is a real equality and the
 * cheapest one available.
 *
 * Pure decisions are exported so a test drives them with recorded payloads; the
 * network and git wiring is at the bottom behind a main guard. Same shape as
 * `scripts/master-red-verdict.mjs` and `scripts/cvl-claim.mjs`.
 */

/**
 * How long master may be ahead of production before it is late.
 *
 * Derived, not picked: measured 2026-08-19, master takes a merge every 4-25
 * minutes and CI takes 15-22, then the deploy itself. A sha should therefore
 * reach production within roughly three quarters of an hour of going green.
 * Sixty gives that a margin without letting an overnight drift — production was
 * once 52 commits behind — go unremarked past one hour.
 */
export const STALE_AFTER_MINUTES = 60;

/**
 * Is production serving master's artifact, and if not, is it late or merely in
 * flight?
 *
 * `pending` exists because "has not deployed yet" and "cannot deploy" are
 * different answers and only one of them needs a person. A head that is not
 * green at all is never late: it has not been offered to production.
 */
export function freshnessVerdict({ servedHash, headHash, headGreenAt, now, commitsBehind }) {
  const artifactMatches = Boolean(servedHash && headHash && servedHash === headHash);
  const behindBy = typeof commitsBehind === 'number' ? commitsBehind : null;

  // THREE STATES, AND `unknown` IS THE ONE THAT COST ME TWO CORRECTIONS.
  //
  // The ARTIFACT is the only DIRECT read of production, and it is narrow:
  // `tracker.js` only changes when tracker source does. The first version of
  // this file trusted it alone and reported `fresh` while production was ten
  // commits behind.
  //
  // So I added the workflow distance — and that is INDIRECT and can be wrong
  // the other way. Deploys on this project are also made by hand
  // (`vercel deploy --prod`), and a hand-deploy leaves no `deploy-prod` run at
  // all. Measured 2026-08-19 12:1xZ: CVL-301's fix was LIVE in production
  // (`?token=` answered `token_in_query`) while the newest successful
  // `deploy-prod` run was `34869f0`, which does not contain it. Reporting that
  // as `stale` would have been an alarm firing on normal operation, which is
  // the thing `#180` correctly refused to build.
  //
  // Hence: `stale` ONLY on direct evidence — the served artifact differs from
  // the one master committed. A matching artifact with master ahead is
  // `unknown`, which says exactly what it could not see instead of guessing.
  if (behindBy === null && artifactMatches) {
    return { fresh: false, state: 'unknown', behindMinutes: 0, commitsBehind: null,
      reason: `production serves master's tracker artifact, and no deploy run is readable — a hand deploy leaves none, so how far production is behind cannot be answered from here` };
  }
  if (artifactMatches && behindBy === 0) {
    return { fresh: true, state: 'fresh', behindMinutes: 0, commitsBehind: 0,
      reason: `production serves master's artifact (${headHash}) and no commit has landed since the last recorded deploy` };
  }
  if (artifactMatches) {
    return { fresh: false, state: 'unknown', behindMinutes: 0, commitsBehind: behindBy,
      reason: `production serves master's tracker artifact and ${behindBy} commit(s) have landed since the last WORKFLOW deploy — the artifact only moves when tracker source does, and a hand deploy leaves no run, so this is unresolvable from outside` };
  }

  // The artifact differs. That IS production, read directly.
  const differ = `production serves ${servedHash ?? '(unreadable)'}, master committed ${headHash ?? '(unreadable)'}` +
    (behindBy === null ? '' : `, ${behindBy} commit(s) since the last recorded deploy`);
  if (!headGreenAt) {
    return { fresh: false, state: 'pending', behindMinutes: 0, commitsBehind: behindBy,
      reason: `${differ} — master's head is not green yet, so it has not been offered to production` };
  }
  const behindMinutes = Math.round((Date.parse(now) - Date.parse(headGreenAt)) / 60_000);
  if (!Number.isFinite(behindMinutes)) {
    return { fresh: false, state: 'pending', behindMinutes: 0, commitsBehind: behindBy,
      reason: `${differ} — unreadable timestamps, refusing to call it late` };
  }
  if (behindMinutes <= STALE_AFTER_MINUTES) {
    return { fresh: false, state: 'pending', behindMinutes, commitsBehind: behindBy,
      reason: `${differ} — green ${behindMinutes}m ago, inside the ${STALE_AFTER_MINUTES}m window` };
  }
  return { fresh: false, state: 'stale', behindMinutes, commitsBehind: behindBy,
    reason: `${differ} — master's head has been green for ${behindMinutes}m, past the ${STALE_AFTER_MINUTES}m window` };
}

/**
 * The sha of the last `deploy-prod` run that actually SHIPPED.
 *
 * Not "the last successful run" — a superseded run stands down and still
 * concludes `success`, which is the whole reason `countNoOpDeploys` exists. A
 * run counts here only when it concluded success AND its `deploy to production`
 * step did not skip.
 *
 * This is the only readable "what is live" this repo has: CLI deploys attach no
 * git metadata (`vercel inspect --json` returns an empty `meta`), and
 * `Convertlyft-Api-Version` is a contract date rather than a build id — I
 * checked, and it does not move per deploy.
 */
export function lastDeployedSha(runs) {
  for (const run of runs ?? []) {
    if (run.conclusion !== 'success') continue;
    const deploy = (run.steps ?? []).find((s) => s.name === 'deploy to production');
    // No step list readable (the API can omit them) — a success is taken at its
    // word, which fails OPEN. The wrong direction here is calling a live
    // production stale, and `commitsBehind` from a too-new sha reads 0.
    if (deploy && deploy.conclusion === 'skipped') continue;
    const shipped = deployedShaOf(run);
    if (shipped) return shipped;
  }
  return null;
}

/**
 * The sha a `deploy-prod` run actually shipped, which is NOT `run.head_sha`.
 *
 * For a run triggered by `workflow_run`, `head_sha` is the tip of master at
 * trigger time. Measured 2026-08-19: run `32261001156` reports `head_sha
 * cb133d2` and its own log says `candidate : 1b542ec … deploying 1b542ec`.
 * Reading `head_sha` at 13:58:17Z therefore yields `cb133d2`, `commitsBehind`
 * 0, and the verdict **FRESH** — while production was serving `1b542ec`, one
 * commit behind. A false FRESH from the alarm whose entire job is to catch a
 * production that is behind.
 *
 * `deploy-prod.yml` now names the candidate in `run-name`, so the runs API
 * returns it in `display_title`. A run with no sha in its title is from before
 * that change: it is UNREADABLE and skipped, not fallen back to `head_sha` —
 * that fallback is the defect. The window heals as soon as one new deploy run
 * exists, and until then the verdict is `unknown`, which is true.
 */
export function deployedShaOf(run) {
  return /\b[0-9a-f]{40}\b/.exec(run?.display_title ?? run?.name ?? '')?.[0] ?? null;
}

/**
 * How many `deploy-prod` runs concluded `success` while shipping nothing.
 *
 * One is normal — a superseded sha stands down on purpose. A RUN of them is the
 * state nothing could see, and it is the number that turns "deploys stopped"
 * from a thing someone notices into a thing that is counted. A FAILED run is
 * not counted here: that is a red and it has its own alarm.
 */
export function countNoOpDeploys(runs) {
  return (runs ?? []).filter((run) => {
    if (run.conclusion !== 'success') return false;
    const deploy = (run.steps ?? []).find((s) => s.name === 'deploy to production');
    return deploy?.conclusion === 'skipped';
  }).length;
}

/**
 * The counts line, as a function so the difference between "asked and the
 * answer was zero" and "never asked" is testable rather than a `${}` in a
 * console.log.
 *
 * It printed `no-op deploy runs in the window: 0` on every run from `f711230`
 * to 2026-08-19 15:0xZ, because the runs read 403'd and the counter started at
 * `0`. The true count over that window was 4. A number that was never asked,
 * rendered as a measured zero, is this ticket's own trap — "read the counts,
 * never the conclusion" is worth nothing if the count is a default.
 *
 * @param {string|null} deployedSha
 * @param {number|null} noOps `null` when the runs API could not be read
 */
export function countsLine(deployedSha, noOps) {
  return `  last shipped: ${deployedSha ?? '(none readable)'} | no-op deploy runs in the window: ${noOps ?? '(unreadable)'}`;
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** Non-zero only on `stale`. Pending is normal operation, not an alarm. */
export function exitCodeFor(verdict) {
  return verdict.state === 'stale' ? 1 : 0;
}

export function isMainModule(argv1, url) {
  if (!argv1) return false;
  try {
    return url === pathToFileURL(argv1).href;
  } catch {
    return false;
  }
}

// --- CLI --------------------------------------------------------------------

// T4: two boots — the lite tracker.js and the full tracker-swaps.js. A change to the swap engine alone
// moves only the second, so both are hashed together: either one differing is a stale production.
const ARTIFACTS = ['tracker.js', 'tracker-swaps.js'];
const ORIGIN = (process.env.CVL_PROD_ORIGIN ?? 'https://convertlyft.example').replace(/\/$/, '');

if (isMainModule(process.argv[1], import.meta.url)) {
  const headSha = execFileSync('git', ['rev-parse', 'origin/master'], { encoding: 'utf8' }).trim();
  // The committed artifact at master's head, read from git rather than from the
  // working tree, so a dirty checkout cannot make production look fresh.
  const headHash = sha256(
    Buffer.concat(ARTIFACTS.map((f) => execFileSync('git', ['show', `${headSha}:apps/web/public/${f}`], { encoding: 'buffer' }))),
  );

  let servedHash = null;
  try {
    const parts = [];
    for (const f of ARTIFACTS) {
      const res = await fetch(`${ORIGIN}/${f}`);
      if (!res.ok) throw new Error(`${f} answered ${res.status}`);
      parts.push(Buffer.from(await res.arrayBuffer()));
    }
    servedHash = sha256(Buffer.concat(parts));
  } catch {
    /* unreadable — reported as such rather than as fresh */
  }

  // When master's head went green, from the check runs on that exact sha.
  let headGreenAt = null;
  try {
    const runs = JSON.parse(
      execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/commits/${headSha}/check-runs`], {
        encoding: 'utf8',
      }),
    );
    headGreenAt =
      (runs.check_runs ?? []).find((r) => r.name === 'test' && r.conclusion === 'success')?.completed_at ?? null;
  } catch {
    /* no gh, no token, or no run yet — pending, which is the safe answer */
  }

  // What is actually live: the sha of the last deploy-prod run that SHIPPED,
  // and how far master has moved since. Failures and no-op successes are both
  // skipped by `lastDeployedSha`, so a run of either shows up here as distance
  // rather than disappearing.
  let commitsBehind = null;
  let deployedSha = null;
  // `null` until the runs API has actually answered. It used to start at 0, so a
  // 403 printed "no-op deploy runs in the window: 0" — a count that was never
  // asked, rendered as a measured zero. That is the exact trap this file's own
  // header quotes, inside the file that quotes it.
  let noOps = null;
  try {
    const runs = JSON.parse(
      execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/deploy-prod.yml/runs?per_page=20`], {
        encoding: 'utf8',
      }),
    ).workflow_runs ?? [];
    const detailed = runs.map((run) => {
      try {
        const jobs = JSON.parse(
          execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${run.id}/jobs`], { encoding: 'utf8' }),
        );
        return { ...run, steps: jobs.jobs?.[0]?.steps ?? [] };
      } catch {
        return run;
      }
    });
    noOps = countNoOpDeploys(detailed);
    deployedSha = lastDeployedSha(detailed);
    if (deployedSha) {
      commitsBehind = Number(
        execFileSync('git', ['rev-list', '--count', `${deployedSha}..${headSha}`], { encoding: 'utf8' }).trim(),
      );
    }
  } catch {
    /* unreadable — reported as "no successful deploy run is readable", never as fresh */
  }

  const verdict = freshnessVerdict({ servedHash, headHash, headGreenAt, now: new Date().toISOString(), commitsBehind });
  console.log(`${verdict.state.toUpperCase()} — ${verdict.reason}`);
  console.log(countsLine(deployedSha, noOps));
  console.log(`::notice::prod-freshness state=${verdict.state} behind_minutes=${verdict.behindMinutes} commits_behind=${verdict.commitsBehind ?? 'unknown'} head=${headSha}`);
  process.exit(exitCodeFor(verdict));
}
