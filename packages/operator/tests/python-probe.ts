import { execFileSync } from 'node:child_process';

/**
 * CVL-271 — the one place in the test tree that decides which python to run.
 *
 * `python3` is not a working interpreter name everywhere. On the Windows box
 * these lanes run on it can resolve to an App Execution Alias that refuses
 * (`Permission denied`) or hangs, while plain `python` answers — so a test
 * that spells `python3` fails, or spends ninety seconds not failing, for a
 * reason that has nothing to do with what it asserts. That cost every lane's
 * suite, not only the file that spelled it.
 *
 * Production keeps `python3`: it is the operator packs' contract
 * (`apps/web/lib/operator-scripts.ts:108`) and nothing here changes it. Only
 * the harness asks rather than assumes — which is what 268, 289 and 290 each
 * grew their own copy of a probe to do. This is the copy they all read.
 */
export const PYTHON_RUNNERS = ['python3', 'python'] as const;

/**
 * Every python call in the suite carries this. A stub that neither answers nor
 * errors then ends the test in seconds rather than at vitest's own timeout,
 * which is the difference between a red suite and a suite that appears hung.
 */
export const PYTHON_TIMEOUT_MS = 30_000;

/** Names what was tried, so "no python" is diagnosable from the output alone. */
export const NO_PYTHON_REASON = `no python interpreter answered --version (tried: ${PYTHON_RUNNERS.join(', ')})`;

/**
 * The one probe: walk the candidate names in order and take the first that
 * works. `answers` is per-harness on purpose — a name that answers
 * `--version` is not necessarily a name that runs a real tool under a scoped
 * child environment, and 268/289/290 measure the second because that is what
 * their tests need.
 */
export async function probePython(
  answers: (runner: string) => boolean | Promise<boolean>,
): Promise<string | undefined> {
  for (const runner of PYTHON_RUNNERS) {
    if (await answers(runner)) return runner;
  }
  return undefined;
}

function versionAnswers(runner: string): boolean {
  try {
    execFileSync(runner, ['--version'], { stdio: 'ignore', timeout: PYTHON_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

const resolved = await probePython(versionAnswers);

/** True when some candidate answered. Tests that shell out skip on `!HAS_PYTHON`. */
export const HAS_PYTHON = resolved !== undefined;

/**
 * Safe to hand to `execFileSync` unconditionally — when nothing answered it is
 * the production name, so the call fails the same way it always did rather
 * than throwing a different error about `undefined`.
 */
export const PYTHON_BIN: string = resolved ?? PYTHON_RUNNERS[0];

if (!HAS_PYTHON) console.warn(`[cvl-tests] ${NO_PYTHON_REASON}`);
