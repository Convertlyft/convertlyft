import { guardPatch, normalisePath, pathAllowed, type GuardVerdict, type GuardedPatchFile } from './diff-guard.ts';

/**
 * CVL-156 S4 — opening a pull request against a customer's repo.
 *
 * The delivery half of what CVL-93 will eventually own. Built here because S4
 * needs exactly this and nothing else of CVL-93's scanner: given a file, a
 * patch and a repo, open ONE draft PR.
 *
 * Three rules, all of them about not being trusted with someone's codebase:
 *
 *  - DRAFT only. A change to a customer's site is proposed, never merged, and a
 *    draft says that in the one place the reviewer is actually looking.
 *  - Deterministic branch name, so idempotency needs no table of ours. A second
 *    run finds the branch already there and opens nothing — GitHub is the
 *    store, the same way the postback lane lets the platform's dedup key be the
 *    backstop rather than trusting only our own guard.
 *  - Path allowlist. A patch may only touch files matching what the caller
 *    declared, so a bug in a scanner cannot become a PR that rewrites CI
 *    config, lockfiles or workflows.
 *  - CVL-88: a REGISTERED RULE ID and a clean guard verdict. The path rule
 *    alone stops a patch reaching `.github/`; it says nothing about a patch
 *    that inserts a script tag into a page it is allowed to touch. The scanner
 *    reads attacker-influenceable content, so lib/diff-guard judges the patch
 *    itself and this function opens nothing that is not `allow`. The check is
 *    HERE, at the only seam that can call the GitHub client, rather than in
 *    something a caller could decline to run.
 *
 * The client is injected. No credentials live here and the seam is testable
 * without a repo, the same shape the conversion postbacks use.
 */

export interface RepoTarget {
  owner: string;
  repo: string;
  base: string;
  /**
   * [removed when published: a note that named a real site or a private business detail]
   *
   * A canonical is the one edit that can tell Google a customer's page is a
   * copy of someone else's, so it is checked against this. Deriving it from
   * `source.url` looked equivalent and was not: the party that supplies the
   * patch supplies the finding, so an attacker could name a competitor as
   * both the source and the destination and the check would agree with
   * itself. A reviewer opened exactly that PR.
   */
  siteOrigin: string;
}

export interface PullRequestClient {
  /**
   * The file as it stands on the base branch, or null when it does not exist.
   *
   * CVL-88: this is what the guard diffs against, and it is read HERE rather
   * than accepted from the caller. A critic passed `before === content`, which
   * made the diff empty and skipped every check — and the threat model is a
   * prompt-injected scanner, which is the same party that would be attesting
   * its own diff. A producer does not get to describe what it changed.
   */
  readFile(target: RepoTarget, path: string): Promise<string | null>;
  branchExists(target: RepoTarget, branch: string): Promise<boolean>;
  createBranch(target: RepoTarget, branch: string): Promise<void>;
  putFile(target: RepoTarget, branch: string, path: string, content: string, message: string): Promise<void>;
  openDraftPr(target: RepoTarget, branch: string, title: string, body: string): Promise<{ url: string }>;
  /**
   * CVL-15 — the pull request already open on `branch`, if the host can be
   * asked. OPTIONAL, and deliberately: `openFixPr`'s idempotency has never
   * needed it (an existing branch means the work is done), and the four fakes
   * in this repo's tests implement only what they exercise. A target that
   * cannot answer this reports "already pushed" without a link, which is worse
   * than a link and much better than a second pull request.
   */
  findPr?(target: RepoTarget, branch: string): Promise<{ url: string; state?: 'open' | 'closed' } | null>;
  /**
   * Task 16 fix round 1 — a file as it stands on `branch`, or null. OPTIONAL like the two around it:
   * "Draft a fix" links an existing pull request only when its branch holds exactly the approved bytes,
   * and a client that cannot read a branch cannot have that link — it refuses instead.
   */
  readFileOnBranch?(target: RepoTarget, branch: string, path: string): Promise<string | null>;
  /**
   * CVL-233 — every file on the base branch.
   *
   * OPTIONAL for the same reason `findPr` is: `openFixPr` has never needed it
   * and the fakes in this repo's tests implement only what they exercise. It
   * exists because `runRepoScan` takes the repository's files as an argument
   * and, until this, nothing in the tree could produce them — a client could
   * read a path it had already been told about and could not ask what the
   * paths were. That is half of why the scan loop had no caller.
   *
   * `null` means the host would not answer. It is deliberately not `[]`: a
   * repository with no files and a question that was refused are different
   * facts, and only one of them may be reported to an owner as "nothing to
   * fix".
   */
  listFiles?(target: RepoTarget): Promise<RepoTree | null>;
}

/** What `listFiles` answers. */
export interface RepoTree {
  /** Blob paths only — a tree entry is a directory and a `commit` entry is a
   *  submodule, whose contents belong to another repository. */
  paths: string[];
  /**
   * GitHub truncates a recursive tree past its own size ceiling and says so
   * [removed when published: a note that named a real site or a private business detail]
   * files must not report "nothing to fix" — that is a confident wrong answer
   * about a repository it never saw.
   */
  truncated: boolean;
}

/** Re-exported so the delivery seam and the guard cannot disagree. */
export { pathAllowed };

/**
 * What a caller proposes: a path and the content it wants there. It does NOT
 * carry the version it replaces — `openFixPr` reads that from the repository,
 * because a producer attesting its own diff is not evidence of anything.
 */
export interface PatchFile {
  path: string;
  content: string;
}

/** What the proposal is about: the finding that triggered it. Provenance is a
 * rule id AND a source, so a bad suggestion is traceable to the page that
 * produced it rather than to "the agent". */
export interface FixSource {
  /** The check that fired, e.g. `IDX-04`. */
  checkId: string;
  /** The URL the finding was made against. */
  url: string;
}

export interface OpenPrResult {
  opened: boolean;
  reason: string;
  url?: string;
  /** The guard's full verdict, so a refusal is traceable to a rule and a match. */
  verdict?: GuardVerdict;
}

/**
 * One producer-supplied value, safe to drop inside a backticked span in a pull
 * request a person reads before merging. CVL-215 S5 wrote it; CVL-240 exported
 * it, because the title and the rule summaries need exactly this and the
 * alternative was a second copy of a sanitiser.
 *
 * IT IS THE LAST STEP, NEVER THE ONLY ONE. A URL should be parsed first —
 * `new URL(href).href` drops CR/LF/TAB and encodes most of what matters — but
 * the WHATWG *query* percent-encode set does not include a backtick, so
 * `?a=\`` survives the parser and closes the span. Found by CVL-240's critic
 * driving the real scanner: the escape produced a clickable link to a domain
 * of the producer's choosing, inside our own sentence. The backtick and the
 * newlines are what break out; both go.
 */
export function inert(value: string): string {
  return value.replace(/[`\r\n]+/g, ' ').trim();
}

/**
 * Open one draft PR carrying the given files.
 *
 * `key` makes the branch name, and therefore makes the operation idempotent:
 * the same fix for the same site produces the same branch, and a branch that
 * exists means the PR was already opened.
 */
export async function openFixPr(
  client: PullRequestClient,
  target: RepoTarget,
  ruleId: string,
  source: FixSource,
  key: string,
  title: string,
  body: string,
  files: PatchFile[],
  /** Task 16 — `error-fix` only: the files the error's stack names, which are that rule's paths. */
  framePaths?: readonly string[],
): Promise<OpenPrResult> {
  if (files.length === 0) {
    // "A site already correct produces no PR" — the acceptance criterion, and
    // the difference between a useful tool and one that opens empty PRs.
    return { opened: false, reason: 'nothing to fix' };
  }

  // CVL-88. The `before` each file is judged against is read from the base
  // branch, never taken from the caller. Deny by default afterwards: only
  // `allow` opens, because a patch whose diff we could not read is not a thing
  // to propose against someone else's repository on their behalf.
  // The path the guard judges is the path the repository receives. Reading or
  // writing the raw string while judging the normalised one is the same
  // "judged one thing, wrote another" defect this file refuses elsewhere.
  const guarded: GuardedPatchFile[] = [];
  for (const f of files) {
    const path = normalisePath(f.path);
    if (path === null) {
      return { opened: false, reason: `refused by the diff guard (block): ${f.path} is not a writable path` };
    }
    const before = await client.readFile(target, path);
    guarded.push(before === null ? { ...f, path } : { ...f, path, before });
  }
  const verdict = guardPatch(ruleId, guarded, target.siteOrigin, framePaths);
  if (verdict.tier !== 'allow') {
    const detail = verdict.violations.length
      ? verdict.violations.map((v) => `${v.path}: ${v.reason}`).join('; ')
      : verdict.notes.join('; ');
    return { opened: false, reason: `refused by the diff guard (${verdict.tier}): ${detail}`, verdict };
  }

  const branch = `convertlyft/${key}`;
  if (await client.branchExists(target, branch)) {
    return { opened: false, reason: 'a pull request for this fix is already open' };
  }

  await client.createBranch(target, branch);
  for (const file of guarded) {
    await client.putFile(target, branch, file.path, file.content, title);
  }
  // CVL-88 provenance: every proposed change names the rule that produced it,
  // so a reviewer can trace a bad suggestion to its source rather than to "the
  // agent". A body without it is a change nobody can attribute.
  // CVL-215 — `source` travels WITH the finding, so it is producer-supplied
  // text landing in the sentence a person reads before merging. It was
  // interpolated raw, so a `source.url` carrying a newline could close the
  // provenance line and write its own paragraph under our name. Both fields
  // become one inert backticked token: the characters that break out of a
  // backtick span, and the newlines that break out of the line, are removed.
  // CVL-255 — this comment used to cite `corsPrBody` as the function that
  // already kept untrusted content out of a PR body. It kept page TEXT out and
  // let the page-derived HOST through raw, and being named here as the good
  // example is a plausible reason nobody re-read it. It now does the same
  // thing this line does; neither is the example for the other.
  const provenance =
    `\n\n---\nProposed by Convertlyft under rule \`${ruleId}\`, from check ` +
    `\`${inert(source.checkId)}\` on \`${inert(source.url)}\`. ` +
    `Draft only — a person merges this, never us.`;
  const pr = await client.openDraftPr(target, branch, title, body + provenance);
  return { opened: true, reason: 'draft pull request opened', url: pr.url, verdict };
}
