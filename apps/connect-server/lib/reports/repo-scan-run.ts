import type { PullRequestClient, RepoTarget } from '../repo-pr.ts';
import { detectFramework, type RepoFile } from './repo-framework.ts';
import { openRepoScanBatch, runRepoScan, type RepoScanRunResult } from './repo-scan-loop.ts';
import type { OpenPrResult } from '../repo-pr.ts';

/**
 * CVL-233 seam 2 — the half between a repository and `runRepoScan`.
 *
 * `runRepoScan` takes `input.files`. Nothing produced them. That is the first
 * half of why the scan loop had no caller: even with a credential and a
 * target, there was nothing to hand it. Seam 1 gave `PullRequestClient` a
 * `listFiles`; this decides which of those paths are worth a request, reads
 * them, and reports what it did NOT see.
 *
 * NO DATABASE AND NO AUTHORIZATION HERE. Both live at the route. Keeping the
 * selection rule free of them is what makes the cap and the truncation
 * assertable against a fake client at all.
 *
 * THE COUNTS ARE THE POINT, not decoration. A scan that read 200 of 4,000
 * files and reports "nothing to fix" is a confident wrong answer about a
 * repository it never saw — the exact failure this project's voice law names.
 * So the outcome carries `scanned`, `skipped`, `truncated` and one `complete`
 * boolean that is true only when the scan actually saw everything.
 */

/**
 * How many files one scan will read.
 *
 * Each read is one request against a customer's repository and against a rate
 * limit shared by every tenant on the installation. 200 covers an ordinary
 * marketing site whole; a monorepo is reported as partial rather than scanned
 * slowly, because a scan an owner waits ninety seconds for is a scan nobody
 * presses twice.
 */
export const SCAN_FILE_LIMIT = 200;

/** Reads in flight at once. Sequential would be forty seconds of latency for
 *  a repository that fits inside the cap; unbounded would be 200 concurrent
 *  requests at one host from one function. */
const READ_CONCURRENCY = 8;

export type RepoScanRunOutcome =
  | {
      /** The host would not, or could not, say what is in the repository. NOT
       *  an empty repository — an unanswered question is never reported to an
       *  owner as "nothing to fix". */
      status: 'cannot_list';
    }
  | ({
      status: 'scanned';
      /** Files actually read and handed to the scanner. */
      scanned: number;
      /** Eligible files the cap left unread. */
      skipped: number;
      /** The host truncated its own listing, so even the path list was partial. */
      truncated: boolean;
      /** True only when nothing was skipped and nothing was truncated. */
      complete: boolean;
    } & RepoScanRunResult);

/**
 * What the scanner can read — `scanSource`'s own `scriptKindFor`, restated here
 * so the selection and the scanner cannot disagree about what is worth reading.
 *
 * CVL-278 added `.html`, and the reason is the whole ticket: `scanCorsGaps`
 * emits its only patch-carrying finding on HTML, the diff guard's `cors-fix`
 * rule accepts `.html` and nothing else, and this selector admitted `[jt]sx?`
 * alone. So the check existed, the guard allowed it, and the fetcher never
 * handed it a file it could fire on — an orphan one layer above the one that
 * ticket set out to close. A critic found it by driving the real fetcher; no
 * test of the scanner could have, because the scanner never chooses its files.
 */
const SCANNABLE_SOURCE = /\.(?:[jt]sx?|html?)$/i;

/** A bundle, not a source. Rewriting one would produce a patch no human wrote
 *  and no build step would keep. */
const MINIFIED = /\.min\.[jt]sx?$/i;

/** Built output, dependencies and vendored copies. Matched on PATH SEGMENTS —
 *  a prefix match would also skip `distribution/`, which is somebody's source. */
const NOT_SOURCE = /(?:^|\/)(?:node_modules|\.next|\.git|\.turbo|dist|build|out|coverage|vendor)(?:\/|$)/;

/** `detectFramework` reads exactly this file, at the root, and every rule's
 *  behaviour depends on what it says. */
const PACKAGE_JSON = 'package.json';

/** `scanRobotsSitemap` reads its bytes. */
const ROBOTS = /(?:^|\/)robots\.txt$/i;

/** `scanRobotsSitemap` only asks whether one EXISTS. Its bytes decide nothing,
 *  so the path travels with empty content and costs no request. */
const SITEMAP = /(?:^|\/)sitemap[\w-]*\.xml$/i;

/**
 * The paths worth a request, in the order the cap should spend on them.
 *
 * `package.json` first and unconditionally: losing it to alphabetical order
 * inside the cap turns a Next repository into an `unknown` one and changes
 * what the scanner is willing to propose at all.
 */
function selectPaths(paths: readonly string[]): { read: string[]; nameOnly: string[] } {
  const read: string[] = [];
  const nameOnly: string[] = [];
  const sources: string[] = [];

  for (const path of paths) {
    if (NOT_SOURCE.test(path)) continue;
    if (path === PACKAGE_JSON) read.push(path);
    else if (ROBOTS.test(path)) sources.push(path);
    else if (SITEMAP.test(path)) nameOnly.push(path);
    else if (SCANNABLE_SOURCE.test(path) && !MINIFIED.test(path)) sources.push(path);
  }

  read.push(...sources);
  return { read, nameOnly };
}

/** `Promise.all` over fixed-size slices. Small enough not to be a library and
 *  the only place in this file that needs one. */
async function readAll(
  client: PullRequestClient,
  target: RepoTarget,
  paths: readonly string[],
): Promise<RepoFile[]> {
  const files: RepoFile[] = [];
  for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
    const slice = paths.slice(i, i + READ_CONCURRENCY);
    const contents = await Promise.all(slice.map((path) => client.readFile(target, path)));
    slice.forEach((path, n) => {
      const content = contents[n];
      // A file that disappeared between the listing and the read — a branch
      // moved. One 404 is not a reason to abandon the other 199, and it is
      // not a finding either.
      if (content !== null && content !== undefined) files.push({ path, content });
    });
  }
  return files;
}

/**
 * Scan `target` and answer one batch per (rule, file) finding. It opens
 * nothing — see `runRepoScan` (S18).
 *
 * Everything it delivers with is already on master and unchanged: `scanRepo`
 * finds and `runRepoScan` batches. There is no second scanner here and no
 * second guard — `openFixPr` still guards and writes, from the approval.
 */
export async function scanRepository(
  client: PullRequestClient,
  target: RepoTarget,
  limit: number = SCAN_FILE_LIMIT,
): Promise<RepoScanRunOutcome> {
  // A host that cannot list must refuse. Scanning nothing and calling it clean
  // is the failure the counts below exist to prevent, and it would be the
  // loudest possible version of it.
  const tree = client.listFiles ? await client.listFiles(target) : null;
  if (!tree) return { status: 'cannot_list' };

  const { read, nameOnly } = selectPaths(tree.paths);
  const within = read.slice(0, limit);
  const skipped = read.length - within.length;

  const files = await readAll(client, target, within);
  const scanInput: RepoFile[] = [...files, ...nameOnly.map((path) => ({ path, content: '' }))];

  // S18 — IT SCANS AND IT STOPS. `runRepoScan` no longer takes the client, so
  // this function cannot open a pull request even by mistake; the batches
  // become proposals and an approval opens one.
  const result = runRepoScan({
    files: scanInput,
    framework: detectFramework(scanInput),
    siteOrigin: target.siteOrigin,
  });

  return {
    status: 'scanned',
    scanned: files.length,
    skipped,
    truncated: tree.truncated,
    complete: skipped === 0 && !tree.truncated,
    ...result,
  };
}

/**
 * S18 — re-scan and open the pull request for ONE (rule, file) batch.
 *
 * Called when an owner approves a repo-scan proposal. The patch is recomputed
 * against the repository AS IT STANDS rather than replayed from the proposal,
 * for the reason `openFixPr` already states about the `before` it diffs
 * against: a patch computed a week ago against a file somebody has since
 * edited is a patch against a file that no longer exists.
 *
 * `null` MEANS THE DEFECT IS GONE, which is a good outcome and not an error —
 * the file was fixed by hand, or by another pull request, between the scan and
 * the approval. The caller turns that into a refusal the owner can read rather
 * than opening a pull request that changes nothing.
 */
export async function openScanBatch(
  client: PullRequestClient,
  target: RepoTarget,
  ruleId: string,
  path: string,
  limit: number = SCAN_FILE_LIMIT,
): Promise<{ result: OpenPrResult } | null> {
  const tree = client.listFiles ? await client.listFiles(target) : null;
  if (!tree) return null;
  const { read, nameOnly } = selectPaths(tree.paths);
  const files = await readAll(client, target, read.slice(0, limit));
  const scanInput: RepoFile[] = [...files, ...nameOnly.map((p) => ({ path: p, content: '' }))];
  const { batches } = runRepoScan({
    files: scanInput,
    framework: detectFramework(scanInput),
    siteOrigin: target.siteOrigin,
  });
  const batch = batches.find(
    (b) => b.findings[0]?.ruleId === ruleId && b.findings[0]?.path === path,
  );
  if (!batch) return null;
  return { result: await openRepoScanBatch(client, target, batch) };
}

/**
 * S18 — the repository as the fix routes need it: the client, the target, the
 * files and the framework.
 *
 * HERE RATHER THAN IN `server.ts`, because this file already owns which paths
 * are worth reading, how many of them, and how to detect the framework. A
 * second copy of that in the server would be a second answer to "what is this
 * repository", and the two would drift the first time the file limit moved.
 *
 * `null` when the host will not list: scanning nothing and calling it a
 * repository is the failure the counts in `scanRepository` exist to prevent.
 */
export async function repoContextOf(
  client: PullRequestClient,
  target: RepoTarget,
  limit: number = SCAN_FILE_LIMIT,
): Promise<{
  client: PullRequestClient;
  target: RepoTarget;
  files: RepoFile[];
  framework: ReturnType<typeof detectFramework>;
} | null> {
  const tree = client.listFiles ? await client.listFiles(target) : null;
  if (!tree) return null;
  const { read, nameOnly } = selectPaths(tree.paths);
  const files = await readAll(client, target, read.slice(0, limit));
  const all: RepoFile[] = [...files, ...nameOnly.map((path) => ({ path, content: '' }))];
  return { client, target, files: all, framework: detectFramework(all) };
}
