import type { CanaryResult } from './contract-canary';

/**
 * CVL-87 — what the RUNNER does with a sweep. The whole decision, as a pure
 * function, so scripts/contract-canary.ts is glue with nothing of its own to
 * get wrong.
 *
 * It lives apart from the probes because it is a different question. The
 * canary answers "did any contract drift"; this answers "should this run
 * fail, and what does the one machine-readable line say". The second question
 * had no test at all while it lived inside a top-level-await script — and
 * CVL-87's 2026-08-13 comment is the case study in what that costs: "the
 * entire suite passed — including all 23 canary tests — while the production
 * entry point could not start."
 *
 * No `server-only`: this touches no credential and opens no socket. It reads a
 * result and an env, and returns text.
 */

/** One line the runner prints, and which stream it belongs on. */
export interface CanaryLine {
  stream: 'warn' | 'error';
  text: string;
}

export interface CanaryReport {
  /** In the order they are printed. */
  lines: CanaryLine[];
  /** The single machine-readable line — the one a log scraper parses. */
  summary: string;
  exitCode: 0 | 1;
}

/**
 * What the runner does about a sweep that asserted nothing.
 *
 * A skip is not drift, so it does not make `CanaryResult.ok` false — the sweep
 * asked no question and says so. But in CI a skip means the runner holds no
 * credential for that probe, and a green step that asserted nothing about
 * Pipedream is precisely the silence this canary exists to break, on the one
 * channel the owner actually reads (GitHub emails on failure only; a
 * `::warning::` is seen by whoever opens the run page, i.e. nobody). So there
 * it is fatal, and it names the fix.
 *
 * The fix is the SKIP's, not this function's. "Set the secrets" is right when
 * the credentials are absent and wrong when they are present and were
 * rejected — the same three names, sending the owner to change something that
 * is already correct. So each skip carries the remediation for its own root
 * cause, and this reads it.
 *
 * Run by hand without vendor secrets it stays a warning: a developer who has
 * no Pipedream credentials has not broken anything.
 *
 * Returns the reason to fail, or null.
 */
export function unassertedIsFatal(
  result: CanaryResult,
  env: Record<string, string | undefined>,
): string | null {
  if (result.skipped.length === 0 || !env.GITHUB_ACTIONS) return null;
  const remedy =
    result.skipped.find((skip) => skip.remedy)?.remedy ??
    'Give this runner the credentials those probes need, or remove this step.';
  return `${result.skipped.length} probe(s) asserted NOTHING on this runner — ${result.skipped
    .map((s) => s.probe)
    .join(', ')}. ${result.skipped[0]!.reason} ${remedy} A canary that reports green while asserting nothing is worse than none.`;
}

/**
 * The runner's verdict: every line to print, the summary, and the exit code.
 *
 * `summary.ok` is the RUN's verdict, not `CanaryResult.ok`'s "no drift". They
 * are different questions and they used to be printed as if they were the
 * same: a run with no credentials in CI emitted the `::error::`, exited 1, and
 * then printed `{"ok":true,...}` — the one line a dashboard reads, reporting
 * health on a run the same script had just declared fatal. Produced here
 * together, from one branch, so they cannot disagree. `failures` and `skipped`
 * still separate drift from silence.
 */
export function canaryReport(
  result: CanaryResult,
  env: Record<string, string | undefined>,
): CanaryReport {
  const lines: CanaryLine[] = [];
  // Printed FIRST, and never as a pass: a probe the sweep could not run has
  // asserted nothing, and reading its silence as "no drift" is the lie this
  // canary exists to prevent.
  for (const skip of result.skipped) {
    lines.push({ stream: 'warn', text: `SKIP ${skip.probe}: ${skip.reason}` });
  }
  for (const failure of result.failures) {
    lines.push({ stream: 'error', text: `DRIFT ${failure.probe}: ${failure.reason}` });
  }
  const unasserted = unassertedIsFatal(result, env);
  if (unasserted) lines.push({ stream: 'error', text: `::error::${unasserted}` });
  const exitCode = !result.ok || unasserted ? 1 : 0;
  return {
    lines,
    summary: JSON.stringify({
      ok: exitCode === 0,
      checked: result.checked,
      skipped: result.skipped.length,
      failures: result.failures.length,
    }),
    exitCode,
  };
}
