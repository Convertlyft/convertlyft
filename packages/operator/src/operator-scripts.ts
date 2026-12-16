import { execFile } from 'node:child_process';

/**
 * CVL-86 s2c-4 — the script-pack runner: the ONE place the operator crosses
 * into the packs' process-level contract.
 *
 * THE PACKS' CONTRACT, HONOURED EXACTLY (tools/README.md):
 *   argv is explicit `--name value` pairs; nothing ambient is read.
 *   stdout is a single JSON object — stderr is never output.
 *   exit 0 = result (possibly legitimately empty)
 *   exit 2 = could not measure → a stated limit that rides INTO the payload
 *   exit 3 = contract/precondition failure → abort the run and page
 *
 * Two failures the packs cannot express are mapped onto exit 3, because the
 * alternative is worse than an abort: stdout that will not parse, and a
 * script that never returns. Both mean "we do not have a result we can
 * trust" — treating either as an empty result would publish silence as
 * data.
 *
 * ponytail: execFile with an argv array (never a shell string), so a value
 * can never become a second command; the flag-smuggling guard below is the
 * belt to that suspenders.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
/** Bounded so a runaway script cannot exhaust the worker's memory. */
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

export type ScriptResult =
  | { exit: 0; json: unknown }
  | { exit: 2; reason: string; json: unknown }
  // `json` is present when the SCRIPT reported the failure (its body
  // carries the verdict) and absent when the PROCESS did (missing
  // interpreter, timeout, kill, unparseable stdout) — the caller needs
  // that difference to tell a failed check from broken infrastructure.
  | { exit: 3; error: string; json?: unknown };

export interface RunScriptOptions {
  /** The interpreter — 'python3' in production, 'node' in the runner's own
   *  tests (the contract is the process boundary, not the language). */
  runner?: string;
  timeoutMs?: number;
  cwd?: string;
  /** Opt-in additions to the child's scoped environment — only for a
   *  variable a pack has proven it needs. The parent env is NEVER
   *  inherited (see childEnv). */
  env?: Record<string, string>;
}

/**
 * Explicit `--name value` pairs, exactly as the packs' parse_argv demands.
 * Returns an error rather than throwing: a bad argument is a contract
 * failure like any other, and it must flow through the SAME abort path —
 * a throw here would reject the whole pack promise and destroy every
 * cannot-measure limit the earlier steps had already stated.
 *
 * ponytail: the value guard is belt, not braces — parse_argv reads pairs
 * positionally and execFile takes an argv array with shell:false, so a
 * value can never occupy a name slot. It stays narrow (a leading `--`
 * only) so legitimate values like `-5` or `2026-08-01--2026-08-07` pass.
 */
function toArgv(args: Record<string, string>): string[] | { error: string } {
  const argv: string[] = [];
  for (const [name, value] of Object.entries(args)) {
    if (!/^[a-z][a-z0-9_-]*$/i.test(name)) {
      return { error: `runScript: argument name is not a flag: ${name}` };
    }
    if (/^--/.test(value)) {
      return { error: `runScript: argument value may not begin with a flag: ${name}` };
    }
    argv.push(`--${name}`, value);
  }
  return argv;
}

/**
 * The child's ENTIRE environment — scoped, never inherited. The packs
 * promise to read nothing ambient and to be byte-deterministic; inheriting
 * this process's env would hand every script the service-role key, the
 * session secret, the Pipedream secret and the Ads developer token, and
 * would let PYTHONPATH/PYTHONSTARTUP inject modules into the interpreter.
 * PYTHONHASHSEED/LC_ALL/TZ are pinned so "same inputs → byte-identical
 * stdout" survives the process boundary.
 */
function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return {
    // NODE_ENV only because this repo's ProcessEnv typing requires it; it
    // is not a secret and the packs ignore it.
    NODE_ENV: process.env.NODE_ENV,
    PATH: process.env.PATH ?? '',
    PYTHONHASHSEED: '0',
    PYTHONDONTWRITEBYTECODE: '1',
    LC_ALL: 'C',
    TZ: 'UTC',
    ...(extra ?? {}),
  };
}

export async function runScript(
  scriptPath: string,
  args: Record<string, string>,
  opts?: RunScriptOptions,
): Promise<ScriptResult> {
  const built = toArgv(args);
  if (!Array.isArray(built)) return { exit: 3, error: built.error };
  const argv = [scriptPath, ...built];
  const runner = opts?.runner ?? 'python3';

  // DISPATCH ON THE TYPE, never coerce. node reports a numeric `code` only
  // for a real exit; a spawn failure carries a STRING code (ENOENT,
  // ERR_CHILD_PROCESS_STDIO_MAXBUFFER) and a signal kill carries
  // `code: null` with `killed` false unless WE killed it — so `code ?? 0`
  // would report an OOM-killed pack as a clean success. The packs flush
  // their JSON BEFORE exiting, so that success would carry a payload the
  // script was in the middle of failing on.
  const { code, stdout, failure } = await new Promise<{
    code: number;
    stdout: string;
    failure?: string;
  }>((resolve) => {
    execFile(
      runner,
      argv,
      {
        timeout: opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_STDOUT_BYTES,
        cwd: opts?.cwd,
        env: childEnv(opts?.env),
        // No shell: argv is passed as an array, so a value can never be
        // re-parsed as a command.
        shell: false,
      },
      (error, out, errOut) => {
        const stderrTail = (errOut ?? '').slice(0, 500).trim();
        if (!error) {
          resolve({ code: 0, stdout: out ?? '' });
          return;
        }
        const raw = error as { code?: unknown; signal?: string | null; killed?: boolean };
        // WE killed it: the timeout fired. Named separately from an
        // external signal because the fix is ours, not the script's.
        if (raw.killed === true) {
          resolve({
            code: -1,
            stdout: '',
            failure: `timed out after ${opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`,
          });
          return;
        }
        if (typeof raw.code === 'number') {
          resolve({ code: raw.code, stdout: out ?? '', failure: stderrTail || undefined });
          return;
        }
        // Not an exit at all: a signal, a missing interpreter, our own
        // maxBuffer cut. Each names itself so the page points at the real
        // fault instead of blaming the script's output.
        const named = raw.signal
          ? `killed by ${raw.signal}`
          : raw.code === 'ENOENT'
            ? `cannot spawn ${runner}: ENOENT`
            : raw.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? `stdout exceeded ${MAX_STDOUT_BYTES} bytes`
              : String(raw.code);
        resolve({ code: -1, stdout: '', failure: stderrTail ? `${named}: ${stderrTail}` : named });
      },
    );
  });

  if (code === -1) {
    return { exit: 3, error: `runScript: ${scriptPath} ${failure ?? 'did not run'}` };
  }

  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    // Unparseable stdout is not an empty result — it is a broken contract.
    return {
      exit: 3,
      error: `runScript: ${scriptPath} did not print a single JSON object on stdout`,
    };
  }

  if (code === 0) return { exit: 0, json };
  if (code === 2) {
    // Every tool in the SEO pack reports its exit-2 reason as `error`, which
    // this read dropped on the floor: the payload's §3 limit rendered as the
    // bare string "could not measure" and the section that must name the
    // specific gap named nothing.
    const body = json as { could_not_measure?: unknown; error?: unknown } | null;
    const reason = body?.could_not_measure ?? body?.error ?? 'could not measure';
    return { exit: 2, reason: String(reason), json };
  }
  const error = (json as { error?: unknown })?.error;
  const detail = failure ? ` (${failure})` : '';
  return {
    exit: 3,
    error: String(error ?? `runScript: ${scriptPath} exited ${code}${detail}`),
    json,
  };
}

export interface PackStep {
  name: string;
  path: string;
  args: Record<string, string>;
}

export interface PackResult {
  /** name → the script's parsed result (exit 0 only). */
  results: Record<string, unknown>;
  /** Stated limits that ride INTO the payload — never failures. */
  cannot_measure: Array<{ script: string; reason: string }>;
  /** Set when a script broke its contract: the pack stops there. */
  aborted: { script: string; error: string } | null;
}

/** Run a pack in order. Exit 2 is collected and the pack continues; exit 3
 *  stops it where it stands, because a contract failure means the payload
 *  downstream cannot be trusted. */
export async function runScriptPack(
  steps: readonly PackStep[],
  opts?: RunScriptOptions,
): Promise<PackResult> {
  const results: Record<string, unknown> = {};
  const cannot_measure: Array<{ script: string; reason: string }> = [];

  for (const step of steps) {
    const out = await runScript(step.path, step.args, opts);
    if (out.exit === 0) results[step.name] = out.json;
    else if (out.exit === 2) cannot_measure.push({ script: step.name, reason: out.reason });
    else return { results, cannot_measure, aborted: { script: step.name, error: out.error } };
  }
  return { results, cannot_measure, aborted: null };
}
