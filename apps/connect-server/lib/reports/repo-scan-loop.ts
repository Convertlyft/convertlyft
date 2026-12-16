import { createHash } from 'node:crypto';
import { inert, openFixPr, type OpenPrResult, type PatchFile, type PullRequestClient, type RepoTarget } from '../repo-pr.ts';
import { normalisePath } from '../diff-guard.ts';
import type { RepoFile } from './repo-framework.ts';
import { scanRepo, type ScanInput, type TierAFinding, type TierBFinding } from './repo-scan.ts';

/**
 * CVL-93 seam 6 — the orchestration seam. Everything upstream of this file
 * is provably safe without a live repo: the guard (CVL-88), the scanner
 * (seam 4). This is where a finding actually becomes `openFixPr`'s call, the
 * same delivery seam CVL-98's content-loop uses for a different producer.
 *
 * One PR per FILE PER RULE. Changed from one PR per finding by CVL-232, and
 * changed deliberately — `276-repo-scan-loop` pinned the old shape, and that
 * pin is rewritten in the same commit rather than quietly deleted.
 *
 * What the old shape actually did, measured with real git before anything was
 * built, because the ticket's own words for it ("silently loses the first
 * fix") are not what happens:
 *
 *   two <img> far apart in one file   -> both PRs merge clean, BOTH fixes live
 *   two <img> adjacent or on one line -> CONFLICT (content) in the OWNER's repo
 *
 * Nothing is lost and nothing is silent. The defect that reaches a customer is
 * the second line: two whole-file patches computed against the same base are
 * two pull requests we already know cannot both be merged, handed over without
 * a word. Composing them removes the conflict instead of reporting it.
 *
 * Composition stops at the RULE boundary, and that is a hard boundary rather
 * than a scoping preference: `guardPatch` judges one patch under ONE
 * registered rule and refuses every byte that rule may not touch, so a patch
 * carrying two rules' edits could only be allowed by weakening CVL-88's
 * control. Within a rule nothing had to be weakened at all — `image-alt`
 * already declares `maxEdits: 20` and `checkTagRule` already counts edits.
 * The scanner simply never produced a patch with more than one to count.
 *
 * Tier-B findings never reach this function's `openFixPr` call at all —
 * there is no `patch` field on the type (seam 4) for them to carry one.
 */

export interface RepoScanOpened {
  /**
   * Every Tier-A finding this one pull request carries — one for most files,
   * more when a single rule fired several times in the same file. Plural since
   * CVL-232: the unit of review is a file's worth of one rule, which is also
   * the unit an owner can actually merge.
   */
  findings: TierAFinding[];
  result: OpenPrResult;
}

export interface RepoScanRunResult {
  /**
   * S18 — WHAT THE SCAN FOUND, NOT WHAT IT OPENED.
   *
   * This field was `opened: RepoScanOpened[]` and the scan wrote a draft pull
   * request per batch as it went. That was one of the three unconnected fix
   * paths decision 12 collapses, and the comment in `github-ops.ts` named this
   * ticket as the one that would stop it: a scan that opens pull requests is a
   * scan that changes somebody's repository without anybody approving it, and
   * the findings appeared in the queue AND as open PRs, which is two places
   * one decision could be made and no place it was recorded.
   *
   * Now the scan produces batches, the batches become proposals, and APPROVING
   * one opens the pull request. One producer, one queue, one approval.
   */
  batches: RepoScanBatch[];
  suggestions: TierBFinding[];
}

/** One file's worth of one rule: the findings and the patch they compose to. */
export interface RepoScanBatch {
  findings: TierAFinding[];
  patch: { path: string; content: string };
  /** The branch this batch would open, so a proposal and its pull request
   *  share one name without the queue re-deriving it. */
  key: string;
}

/**
 * The branch key, and therefore idempotency: same rule + same path + same
 * proposed bytes -> same key -> a re-scan finds the branch already open.
 *
 * Keyed on the PATCH CONTENT rather than on a finding, so a file whose fixes
 * now travel together gets one branch named after what it actually carries —
 * and a file with a single finding still hashes byte-identical content, so it
 * keeps the branch name it had before CVL-232 and no pull request already
 * sitting in a customer's repository is re-opened under a new name.
 */
/**
 * CVL-240 — the path the write actually uses, in one place. `openFixPr` reads,
 * guards and writes at the NORMALISED path ("the path the guard judges is the
 * path the repository receives"), and the branch key has always been keyed on
 * it. The TITLE was built from the raw one, so a pull request could name one
 * file in its sentence and touch another in its diff.
 */
function writePathOf(path: string): string {
  return normalisePath(path) ?? path;
}

function branchKeyFor(ruleId: string, path: string, content: string): string {
  const normalised = writePathOf(path);
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
  const slug = `${ruleId}-${normalised}`.replace(/[^\w.-]+/g, '-');
  return `${slug}-${hash}`;
}

/**
 * The one contiguous span in which `after` differs from `before`, as an edit.
 *
 * Every Tier-A patch is exactly that: `spliceAfterTagName` inserts an
 * attribute at a node's own source position, the https rule replaces one
 * `href=`, robots-sitemap rewrites the tail. The scanner emits the RESULT
 * rather than the edit, so the edit is recovered here from the common prefix
 * and common suffix — the minimal span covering the change whatever the
 * producer did, so a future rule that moves more than one region still
 * composes, only more coarsely.
 */
function spliceOf(before: string, after: string): { start: number; end: number; text: string } {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start += 1;
  let tail = 0;
  while (tail < limit - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

/**
 * Apply every finding's edit to the file the scanner read, tail first so the
 * offsets of the edits still to come stay valid.
 *
 * There is no overlap check, on purpose. Two edits under one rule come from
 * two distinct AST nodes and cannot claim the same bytes, so a check here
 * could never fail — and a guard that cannot fail is not a guard. If a future
 * rule ever does overlap itself, the composed bytes stop matching what that
 * rule may produce and `guardPatch` refuses the pull request: the control
 * already exists, sits at the only seam that can call the GitHub client, and
 * no caller can decline to run it.
 */
function composeSplices(source: string, findings: readonly TierAFinding[]): string {
  const edits = findings.map((f) => spliceOf(source, f.patch.content)).sort((a, b) => b.start - a.start);
  let out = source;
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

interface FixBatch {
  findings: TierAFinding[];
  patch: PatchFile;
}

/**
 * Group Tier-A findings into the pull requests they will travel in: one batch
 * per (rule, file), in the order the scanner found them.
 */
function batchTierA(tierA: readonly TierAFinding[], files: readonly RepoFile[]): FixBatch[] {
  const sources = new Map(files.map((f) => [normalisePath(f.path) ?? f.path, f.content]));
  const groups = new Map<string, TierAFinding[]>();
  for (const finding of tierA) {
    const key = `${finding.ruleId}\n${normalisePath(finding.path) ?? finding.path}`;
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }

  const batches: FixBatch[] = [];
  for (const findings of groups.values()) {
    const head = findings[0]!;
    // A finding's path is always one of the scanned files — the scanner has no
    // other way to produce one — so this lookup misses only if that stops being
    // true, and then each finding travels alone exactly as it did before
    // CVL-232 rather than composing against a file nobody read.
    const source = findings.length > 1 ? sources.get(normalisePath(head.path) ?? head.path) : undefined;
    if (source === undefined) {
      for (const finding of findings) batches.push({ findings: [finding], patch: finding.patch });
      continue;
    }
    batches.push({ findings, patch: { path: head.patch.path, content: composeSplices(source, findings) } });
  }
  return batches;
}

/**
 * Scan, batch, and STOP (S18).
 *
 * It takes no client and no target any more, which is the point: this function
 * cannot write to a repository even by mistake. `openRepoScanBatch` below is
 * the one door, and it is called from an approval.
 */
export function runRepoScan(input: ScanInput): RepoScanRunResult {
  const scan = scanRepo(input);
  const batches = batchTierA(scan.tierA, input.files).map(({ findings, patch }) => ({
    findings,
    patch,
    key: branchKeyFor(findings[0]!.ruleId, findings[0]!.path, patch.content),
  }));
  return { batches, suggestions: scan.tierB };
}

/**
 * Open the draft pull request for ONE batch, on approval.
 *
 * Everything it delivers with is unchanged — `openFixPr` still reads the base
 * branch itself, still runs the diff guard, still refuses a branch that
 * exists. What moved is WHO asks, and when.
 */
export async function openRepoScanBatch(
  client: PullRequestClient,
  target: RepoTarget,
  batch: RepoScanBatch,
): Promise<OpenPrResult> {
  const head = batch.findings[0]!;
  return openFixPr(
    client,
    target,
    head.ruleId,
    { checkId: head.checkId, url: head.url },
    batch.key,
    // CVL-240 — normalised so the sentence names the file the diff touches,
    // and inert because a path is producer-chosen text like any other.
    `SEO fix: ${head.ruleId} on ${inert(writePathOf(head.path))}`,
    batch.findings.map((f) => f.summary).join('\n\n'),
    [batch.patch],
  );
}
