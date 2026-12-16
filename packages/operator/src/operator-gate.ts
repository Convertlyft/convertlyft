import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScript } from './operator-scripts';

/**
 * CVL-86 s2c-6 — the publish gate: the S7 CLIs (output_contract_lint and
 * numeric_fidelity), run through the same process contract as the packs.
 *
 * THIS IS THE LAST THING between a model's prose and an owner's dashboard.
 * Both CLIs run, always: a report can satisfy the six-section skeleton
 * while carrying an invented numeral, and a report with impeccable numbers
 * can be missing §6. Either failure blocks publication with a NAMED reason
 * (the pipeline turns that into failed_fidelity + an alert, and no report
 * row is ever written).
 *
 * A gate that cannot RUN blocks too. "We could not check" is not "it
 * passed" — a missing interpreter or a moved script must never become a
 * silent publication.
 *
 * The CLIs read files (their argv is `--report/--draft <path> --payload
 * <path>`), so the report and payload are written to a scratch directory
 * for the length of the check and removed after.
 */

export interface GateOptions {
  /** Absolute path to output_contract_lint (per-operator copy). */
  lintPath: string;
  /** Absolute path to numeric_fidelity (per-operator copy). */
  fidelityPath: string;
  runner?: string;
  /** Where the scratch files land; defaults to the OS temp dir. */
  workdir?: string;
}

export type GateResult =
  | { ok: true }
  // `infra: true` = the gate could not RUN (missing interpreter, timeout,
  // broken script). Publication still stops, but the fault is OURS and the
  // page must not blame the model for it.
  | { ok: false; reason: string; infra?: true };

/** The CLIs put their verdict in the BODY, not in an `error` key: a failed
 *  check is exit 3 with `{unmatched_numerals: [...]}` or `{findings: [...]}`.
 *  Reading the body is the difference between "numeral 42 is not in the
 *  payload" and "exited 3". */
function reasonFromBody(label: string, json: unknown, fallback: string): string {
  const body = (json ?? {}) as {
    unmatched_numerals?: unknown[];
    unresolved_currency?: unknown[];
    bet_findings?: Array<{ detail?: unknown }>;
    findings?: Array<{ rule?: unknown; detail?: unknown }>;
  };
  const parts: string[] = [];
  const numerals = [...(body.unmatched_numerals ?? []), ...(body.unresolved_currency ?? [])];
  if (numerals.length > 0) parts.push(`numerals absent from the payload: ${numerals.join(', ')}`);
  for (const bet of body.bet_findings ?? []) if (bet?.detail) parts.push(String(bet.detail));
  for (const finding of body.findings ?? []) {
    if (finding?.rule) parts.push(`${String(finding.rule)}: ${String(finding.detail ?? '')}`.trim());
  }
  return parts.length > 0 ? `${label}: ${parts.join('; ')}` : `${label}: ${fallback}`;
}

export async function operatorGate(
  reportMd: string,
  payload: unknown,
  opts: GateOptions,
): Promise<GateResult> {
  const scratch = await mkdtemp(join(opts.workdir ?? tmpdir(), 'cvl-gate-'));
  const reportPath = join(scratch, 'report.md');
  const payloadPath = join(scratch, 'payload.json');
  try {
    await writeFile(reportPath, reportMd, 'utf8');
    await writeFile(payloadPath, JSON.stringify(payload), 'utf8');

    // The lint's argv names the report; the fidelity gate's names the draft
    // — the CLIs' own contracts, not a convention this module invents.
    const checks: Array<{ label: string; path: string; args: Record<string, string> }> = [
      {
        label: 'output contract',
        path: opts.lintPath,
        args: { report: reportPath, payload: payloadPath },
      },
      {
        label: 'numeric fidelity',
        path: opts.fidelityPath,
        args: { draft: reportPath, payload: payloadPath },
      },
    ];

    for (const check of checks) {
      const out = await runScript(check.path, check.args, {
        runner: opts.runner,
        cwd: scratch,
      });
      if (out.exit === 0) continue;
      if (out.exit === 2) {
        // A gate cannot be "unable to measure" — it either checked or it
        // did not, and "did not" blocks, as infrastructure.
        return { ok: false, reason: `${check.label} gate could not run: ${out.reason}`, infra: true };
      }
      if (out.json === undefined) {
        // The PROCESS failed: no interpreter, a timeout, a kill, garbage on
        // stdout. Publication stops, but this is our fault, not the model's.
        return { ok: false, reason: `${check.label} gate could not run: ${out.error}`, infra: true };
      }
      // The SCRIPT reported a failed check — name what it found.
      return { ok: false, reason: reasonFromBody(check.label, out.json, out.error) };
    }
    return { ok: true };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
