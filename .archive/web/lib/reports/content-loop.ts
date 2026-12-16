import 'server-only';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CrawlFetch } from '../site-crawl';
import { runScript } from '../operator-scripts';
import {
  openFixPr,
  type FixSource,
  type OpenPrResult,
  type PatchFile,
  type PullRequestClient,
  type RepoTarget,
} from '../repo-pr';
import { checkCitations, type Citation, type CitationReport } from './citation-check';

/**
 * CVL-98 / SEO S10 — the forbidden merge, closed: nothing here can open a
 * draft PR without first clearing both a verified-facts gate and a
 * scaled-abuse gate. Neither gate is re-implemented — the citation verifier
 * is `checkCitations` (seam 3) called in-process, and the site-level guard is
 * `slop_guard.py` (seam 1) called exactly the way every other pack script is
 * called (`runScript`, CVL-86 s2c-4's process boundary), never re-shelled out
 * by hand here.
 *
 * A candidate that fails EITHER gate opens no PR at all — refusing is the
 * whole point, not a fallback to a smaller or hedged publication.
 *
 * CVL-233 — THIS LOOP IS DELIBERATELY DORMANT, and that is a decision rather
 * than a gap. CVL-233 gave `runRepoScan` its production caller
 * (`POST /api/connect/github/scan`) and deliberately gave this one none.
 *
 * The reason is not "no time". This loop publishes PAGES — new copy on a
 * customer's site — and the copy has to come from somewhere. The pipeline that
 * produces it honestly (evidence pack -> draft -> adversarial fact-check) is
 * not in this product yet, so wiring the delivery half today would give an
 * owner a button whose only available input is a draft nobody verified. That
 * is the one thing this project's voice law forbids outright.
 *
 * The repo scan is different in exactly the way that matters: every Tier-A
 * patch is derived mechanically from the customer's own file by a registered
 * rule, and `guardPatch` refuses every byte outside that rule. There is no
 * sentence in it that anyone had to believe.
 *
 * `360-repo-scan-route.test.ts` asserts this file has no non-test importer, so
 * the day someone wires it, that test says so and this comment gets re-read.
 */

export interface PublishedPage {
  url: string;
  title?: string;
  h1?: string;
  body_text?: string;
}

export interface ContentCandidate {
  url: string;
  title: string;
  h1: string;
  body_text: string;
}

export interface ContentPublishResult extends OpenPrResult {
  citation_report: CitationReport;
  slop_findings: string[];
  fidelity_findings: string[];
  myth_findings: string[];
}

export interface ContentPublishDeps {
  fetch: CrawlFetch;
  /** Path to slop_guard.py — injected so a test can point at a fixture copy. */
  slopGuardPath: string;
  /** Path to numeric_fidelity.py — same fixture-injection contract as
   *  slopGuardPath. */
  fidelityPath: string;
  /** Path to myth_check.py (CVL-152) — same fixture-injection contract. */
  mythCheckPath: string;
  /** Path to the myth register the claim checker reads. Per-operator: the
   *  CRO copy lane's is `cvl-cro-operator/reference/cro-facts.md`, the SEO
   *  one is `cvl-seo-operator/reference/facts.md` §4. Injected rather than
   *  resolved here for the same reason the tool paths are: `apps/web/lib` does
   *  not know where `.claude/skills` is. `operator-worker.ts:89` is where this
   *  repo resolves that directory today — for `operatorGate`, not for this
   *  function, which as of CVL-152 still has no production caller. */
  mythRegisterPath: string;
  /** 'python3' in production; a test may inject 'node' against a fixture
   *  standing in for the tool, the same way runScript's own tests do — the
   *  contract this call depends on is the process boundary, not the
   *  interpreter, and slop_guard.py's own behaviour is 265's to prove. */
  runner?: string;
}

/** Writes the one JSON doc slop_guard.py's `--doc` contract needs, runs it,
 *  and always cleans up — this candidate's facts never outlive the check. */
async function runSlopGuard(
  candidate: ContentCandidate,
  published: readonly PublishedPage[],
  slopGuardPath: string,
  runner: string | undefined,
): Promise<{ blocked: boolean; findings: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'cvl-content-loop-'));
  try {
    const docPath = join(dir, 'doc.json');
    await writeFile(
      docPath,
      JSON.stringify({
        meta: { pulled_at: new Date().toISOString(), evidence: 'measured' },
        candidate,
        published,
      }),
    );
    const result = await runScript(slopGuardPath, { doc: docPath }, runner ? { runner } : undefined);
    if (result.exit === 3) {
      // A contract failure is not "clean" — refuse, the same way a citation
      // we could not check is never counted as a citation we cleared.
      return { blocked: true, findings: [`slop_guard.py did not run: ${result.error}`] };
    }
    if (result.exit === 2) {
      // "Could not measure" is not "measured clean" — an unmeasured candidate
      // is refused, the same way an unreachable citation blocks rather than
      // passing by default.
      return { blocked: true, findings: [`slop_guard.py could not measure: ${result.reason}`] };
    }
    const body = result.json as {
      publication_blocked?: boolean;
      findings?: Array<{ check_id: string; severity: string }>;
    } | null;
    const findings = (body?.findings ?? []).map((f) => `${f.check_id} (${f.severity})`);
    return { blocked: Boolean(body?.publication_blocked), findings };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every citation's own verified quote is the payload's legal-numerals
 *  source: those words already cleared `checkCitations` (fetched, matched
 *  verbatim), so a numeral drawn from one is sourced by definition. Nothing
 *  else feeds the payload — an interview slot the drafter used but never
 *  cited is not a numeral this gate can vouch for. */
async function runNumericFidelity(
  draftText: string,
  citations: readonly Citation[],
  fidelityPath: string,
  runner: string | undefined,
): Promise<{ blocked: boolean; findings: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'cvl-content-fidelity-'));
  try {
    const draftPath = join(dir, 'draft.md');
    const payloadPath = join(dir, 'payload.json');
    await writeFile(draftPath, draftText);
    await writeFile(payloadPath, JSON.stringify({ citations: citations.map((c) => ({ quote: c.quote })) }));
    const result = await runScript(
      fidelityPath,
      { draft: draftPath, payload: payloadPath },
      runner ? { runner } : undefined,
    );
    if (result.exit === 0) return { blocked: false, findings: [] };
    if (result.exit === 3 && result.json === undefined) {
      return { blocked: true, findings: [`numeric_fidelity.py did not run: ${result.error}`] };
    }
    const body = result.json as {
      unmatched_numerals?: string[];
      unresolved_currency?: string[];
      bet_findings?: Array<{ detail?: string }>;
    } | null;
    const findings = [
      ...(body?.unmatched_numerals ?? []).map((n) => `unmatched numeral: ${n}`),
      ...(body?.unresolved_currency ?? []).map((n) => `unresolved currency: ${n}`),
      ...(body?.bet_findings ?? []).map((b) => b.detail ?? 'bet finding'),
    ];
    // CVL-152, found by this ticket's critic and fixed here because leaving it
    // would make this file disagree with itself in twenty lines. `runSlopGuard`
    // above refuses an exit-2 in as many words — "could not measure is not
    // measured clean" — and this one fell straight through to the body read,
    // where an exit-2 or an unrecognised exit-3 body yields an EMPTY findings
    // list and therefore `blocked: false`. A numeral gate that could not check
    // the numerals was reporting the draft clean, on the one path in this repo
    // whose whole job is that a figure shown to an owner is real.
    // Exit 0 already returned above, so reaching here at all means the tool
    // did not pass the draft — an empty findings list is the tool failing to
    // say why, never the draft being clean.
    if (findings.length === 0) {
      return {
        blocked: true,
        findings: [`numeric_fidelity.py could not measure: ${result.exit === 2 ? result.reason : result.error}`],
      };
    }
    return { blocked: findings.length > 0, findings };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * CVL-152 / CRO S7 — the claim checker, in the fact-checker's leg of the
 * chain rather than beside it. `seo-fact-checker.md`'s rules already say
 * "check the myth register"; until this call existed that was a sentence a
 * model was asked to remember, and `myth_check.py` was a tool nothing ran.
 *
 * A CITATION GATE CANNOT DO THIS JOB, which is why this is a fourth gate and
 * not a fourth check inside one of the three. `checkCitations` proves a quote
 * exists at a URL; a myth-register claim is wrong even when it is quoted
 * accurately, and `numeric_fidelity.py` would clear "the industry average is
 * 2–3%" whenever 2 and 3 appear in the payload — on a conversion payload they
 * always do. The search that says so is in `myth_check.py`'s own header.
 *
 * The whole document goes in, not the body alone: a myth in an H1 or a title
 * is the worst place for one, and the tool's `myth_unanswered` rule is
 * document-scoped — it needs to see everything a reader would.
 *
 * IT GOES IN AS MARKDOWN, AND THE `#` PREFIXES ARE LOad-BEARING. The tool's
 * refutation test is sentence-scoped, and a heading cannot carry a
 * counter-fact clause without ceasing to be a heading — so a title naming a
 * myth over a body that refuses it read as an assertion, and the honest
 * debunk page was the one refused. `myth_check.py` judges a `#` line against
 * the whole document instead, the way it already judges a quotation. Passing
 * these three fields as bare lines would silently lose that.
 */
async function runMythCheck(
  candidate: ContentCandidate,
  mythCheckPath: string,
  registerPath: string,
  runner: string | undefined,
): Promise<{ blocked: boolean; findings: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'cvl-content-myth-'));
  try {
    const draftPath = join(dir, 'draft.md');
    await writeFile(draftPath, `# ${candidate.title}\n\n## ${candidate.h1}\n\n${candidate.body_text}\n`);
    const result = await runScript(
      mythCheckPath,
      { draft: draftPath, register: registerPath },
      runner ? { runner } : undefined,
    );
    if (result.exit === 0) return { blocked: false, findings: [] };
    if (result.exit === 2) {
      // An empty or moved register means the check has no claims to apply,
      // which is NOT the same fact as "this draft carries no myth" — refuse,
      // exactly as the slop and fidelity gates above refuse an unmeasured
      // candidate. A register nobody notices went missing is how a claim
      // checker becomes decoration.
      return { blocked: true, findings: [`myth_check.py could not measure: ${result.reason}`] };
    }
    if (result.json === undefined) {
      return { blocked: true, findings: [`myth_check.py did not run: ${result.error}`] };
    }
    const body = result.json as {
      findings?: Array<{ claim?: string; counter_fact?: string; rule?: string }>;
    } | null;
    // The counter-fact rides along because a writer sent back with "you
    // asserted a myth" has to guess, and a writer sent back with the register's
    // own answer does not.
    const findings = (body?.findings ?? []).map(
      (f) => `${f.rule ?? 'myth'}: "${f.claim ?? ''}" — ${f.counter_fact ?? ''}`,
    );
    return {
      blocked: true,
      findings: findings.length > 0 ? findings : ['myth_check.py rejected the draft and named nothing'],
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The one path from a drafted, cited page to a draft PR. Every refusal names
 * which gate stopped it, because "no PR" with no reason attached is
 * indistinguishable from success to whoever is reading the run.
 */
export async function attemptContentPublish(
  candidate: ContentCandidate,
  citations: readonly Citation[],
  published: readonly PublishedPage[],
  file: PatchFile,
  pr: { client: PullRequestClient; target: RepoTarget; key: string; title: string; body: string },
  deps: ContentPublishDeps,
): Promise<ContentPublishResult> {
  const citation_report = await checkCitations(citations, { fetch: deps.fetch });
  const slop = await runSlopGuard(candidate, published, deps.slopGuardPath, deps.runner);
  const fidelity = await runNumericFidelity(candidate.body_text, citations, deps.fidelityPath, deps.runner);
  const myth = await runMythCheck(candidate, deps.mythCheckPath, deps.mythRegisterPath, deps.runner);
  const gated = {
    citation_report,
    slop_findings: slop.findings,
    fidelity_findings: fidelity.findings,
    myth_findings: myth.findings,
  };

  if (citation_report.publication_blocked) {
    return {
      opened: false,
      reason: 'refused: an unverified citation blocks publication — see citation_report.verdicts',
      ...gated,
    };
  }
  if (slop.blocked) {
    return {
      opened: false,
      reason: `refused: the site-level guard blocks this publication — ${slop.findings.join(', ')}`,
      ...gated,
    };
  }
  if (fidelity.blocked) {
    return {
      opened: false,
      reason: `refused: numeric fidelity blocks this publication — ${fidelity.findings.join(', ')}`,
      ...gated,
    };
  }
  if (myth.blocked) {
    return {
      opened: false,
      reason: `refused: the claim checker blocks this publication — ${myth.findings.join(', ')}`,
      ...gated,
    };
  }

  // CVL-88's guard registers rules by shape, and there is no tag/line shape
  // for a whole new page — content-loop's own four gates above ARE the
  // verification a "finding" would otherwise carry, so the source they trace
  // to is the candidate itself, not a scanner check id.
  const source: FixSource = { checkId: 'content-loop-publish', url: candidate.url };
  const result = await openFixPr(pr.client, pr.target, 'content-page', source, pr.key, pr.title, pr.body, [file]);
  return { ...result, ...gated };
}
