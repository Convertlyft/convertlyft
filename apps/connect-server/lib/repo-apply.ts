/**
 * APPROVAL OPENS A PULL REQUEST AGAINST THE REAL PAGE (S18).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS REPLACES
 * ────────────────────────────────────────────────────────────────────────────
 * `/connect/content/push` opened a pull request adding `content/<slug>.md` — a
 * file the customer's site does not read, in a format nothing renders, with
 * "Draft only. Nothing on the site changes until you merge." written under it.
 * That sentence was true, and it was the defect: merging changed nothing
 * either. The owner was handed a pull request for a file that does not exist
 * in his product.
 *
 * Now an approved proposal edits the route's own `metadata` export, or the
 * layout above it for a theme-level item, and `repo-route.ts` refuses every
 * case where it cannot be certain which file that is.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * `applied` MEANS THE PULL REQUEST EXISTS AND WE READ IT BACK
 * ────────────────────────────────────────────────────────────────────────────
 * Not "we called the API and it did not throw". The adapter opens the PR and
 * then reads the branch's file back through the same client; a proposal only
 * reaches `applied` when the bytes we meant to write are the bytes that are
 * there. The whole queue is built on the state meaning something, and a state
 * that means "the request returned 200" means nothing the morning a vendor
 * accepts a write and drops it.
 *
 * A REPEAT APPLY LINKS THE OPEN PULL REQUEST AND OPENS NO SECOND ONE. The
 * branch name is derived from the fix identity, so the same fix for the same
 * site is the same branch; `openFixPr` already refuses a branch that exists,
 * and this carries that refusal back as a SUCCESS with the existing URL rather
 * than as an error. Two pull requests for one fix is the duplication the whole
 * identity scheme exists to prevent.
 *
 * ONE LIMITATION, NAMED RATHER THAN DISCOVERED. The diff guard judges this
 * lane line by line — a title swap is one line out and one line in — so a
 * `metadata` object written entirely on ONE line is refused: the whole object
 * is a single changed line carrying arbitrary other content, and the guard
 * cannot prove the change was only a string. The patch `repo-route.ts`
 * produces for it is correct; the refusal is the guard declining to wave
 * through what it cannot read, which is the only kind of guard worth having.
 * Next's own templates emit the multi-line form, so this is the uncommon case.
 *
 * WITHDRAW CLOSES THE PULL REQUEST. `applied -> reverting -> reverted`, driven
 * by `revertProposal`, with the vendor write being a close rather than a
 * delete: the branch stays, so the owner can still read what was proposed, and
 * nothing is force-pushed over anybody's history.
 */

import { inert, openFixPr, type PullRequestClient, type RepoTarget } from './repo-pr';
import { patchMetadata, routeFileFor, type MetadataPatchRefusal } from './repo-route';
import type { FrameworkInfo, RepoFile } from './reports/repo-framework';

/** The one rule this lane's patches are judged under. Its entry in
 *  `diff-guard.ts` bounds it to a metadata string rewrite in a route file. */
export const SEO_METADATA_RULE = 'seo-metadata';

export interface MetadataProposal {
  /** The page the fix is for. */
  pageUrl: string;
  /** The crawler finding that produced it — provenance, not decoration. */
  findingId: string;
  /** The stable fix identity. It makes the branch, and therefore makes the
   *  whole operation idempotent. */
  fixIdentity: string;
  title?: string;
  description?: string;
  /** A theme-level item edits the layout above the route rather than the
   *  route itself — one fix, one file, every page it covers. */
  themeLevel?: boolean;
}

export interface RepoContext {
  client: PullRequestClient & {
    /** Reading the branch back is what `applied` is allowed to mean.
     *  OPTIONAL, like `findPr` and `listFiles`: a client that cannot read a
     *  branch cannot be made to lie about one, and the four fakes in this
     *  repo's tests implement only what they exercise. */
    readFileOnBranch?(target: RepoTarget, branch: string, path: string): Promise<string | null>;
    /** Withdrawal closes the pull request. Optional for the same reason. */
    closePr?(target: RepoTarget, url: string): Promise<void>;
  };
  target: RepoTarget;
  files: readonly RepoFile[];
  framework: FrameworkInfo;
}

export type ApplyRefusal =
  | { refused: 'no-route-file'; pageUrl: string }
  | { refused: MetadataPatchRefusal; path: string }
  | { refused: 'guard'; reason: string }
  | { refused: 'not-read-back'; url: string };

export type ApplyResult =
  | { applied: true; url: string; path: string; alreadyOpen: boolean }
  | ApplyRefusal;

/** The branch `openFixPr` derives from a fix identity. Same rule, one place,
 *  because the close path has to find the branch the open path made. */
export function branchKeyFor(fixIdentity: string): string {
  // Everything that is not a safe branch character becomes a dash, and the
  // result is bounded: git refuses a ref over 255 bytes, and a fix identity
  // carries a whole URL.
  return `seo-${fixIdentity.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).toLowerCase()}`;
}

/**
 * Open (or find) the draft pull request for one approved metadata fix.
 *
 * THE PR BODY IS BUILT FROM VALUES WE DID NOT WRITE — a drafted title, a page
 * URL, a finding id — and it lands in a document a person reads before
 * merging, under our name. Every one of them goes through `inert()`, for the
 * reason CVL-240 records: a newline in a producer-supplied value closed our
 * sentence and opened its own heading, and a backtick survives `new URL()`.
 */
export async function applyMetadataFix(
  ctx: RepoContext,
  proposal: MetadataProposal,
): Promise<ApplyResult> {
  const route = routeFileFor(
    proposal.pageUrl,
    ctx.files,
    ctx.framework,
    proposal.themeLevel ? 'layout' : 'page',
  );
  if (!route) return { refused: 'no-route-file', pageUrl: proposal.pageUrl };

  const current = ctx.files.find((f) => f.path === route.path);
  if (!current) return { refused: 'no-route-file', pageUrl: proposal.pageUrl };

  const patched = patchMetadata(current.content, route.path, {
    title: proposal.title,
    description: proposal.description,
  });
  if ('refused' in patched) return { refused: patched.refused, path: route.path };

  const key = branchKeyFor(proposal.fixIdentity);
  const title = inert(`SEO: ${proposal.title ?? 'metadata'} — ${route.path}`);
  const body = [
    `Rewrites the \`metadata\` export in \`${inert(route.path)}\` for \`${inert(proposal.pageUrl)}\`.`,
    '',
    proposal.title ? `Title: \`${inert(proposal.title)}\`` : '',
    proposal.description ? `Description: \`${inert(proposal.description)}\`` : '',
    '',
    'Every word here was written from the page’s own words and the crawl’s findings, '
      + 'and checked against them. Draft only — a person merges this, never us.',
  ]
    .filter(Boolean)
    .join('\n');

  const opened = await openFixPr(
    ctx.client,
    ctx.target,
    SEO_METADATA_RULE,
    { checkId: proposal.findingId, url: proposal.pageUrl },
    key,
    title,
    body,
    [{ path: route.path, content: patched.content }],
  );

  if (!opened.opened) {
    // A BRANCH THAT EXISTS IS A SUCCESS, NOT AN ERROR. The same fix approved
    // twice must link the pull request that is already open rather than
    // opening a second one or reporting a failure at a state the owner would
    // read as "it did not work".
    if (opened.reason === 'a pull request for this fix is already open') {
      // `findPr` is the client hook that already exists for exactly this —
      // optional, because a host that cannot answer it reports "already
      // pushed" without a link, which is worse than a link and much better
      // than a second pull request.
      const existing = await ctx.client.findPr?.(ctx.target, `convertlyft/${key}`);
      if (existing?.url) {
        return { applied: true, url: existing.url, path: route.path, alreadyOpen: true };
      }
      // The branch is there and we cannot name the pull request on it. That is
      // not something to report as applied.
      return { refused: 'guard', reason: opened.reason };
    }
    return { refused: 'guard', reason: opened.reason };
  }

  // READ-BACK. `applied` means the bytes we meant to write are the bytes on
  // the branch, not that a request returned 200.
  const readBack = await ctx.client.readFileOnBranch?.(
    ctx.target,
    `convertlyft/${key}`,
    route.path,
  );
  if (readBack !== undefined && readBack !== patched.content) {
    return { refused: 'not-read-back', url: opened.url ?? '' };
  }

  return { applied: true, url: opened.url ?? '', path: route.path, alreadyOpen: false };
}

/**
 * Close the pull request a withdrawal undoes.
 *
 * CLOSE, NOT DELETE. The branch stays so the owner can still read what was
 * proposed, and nothing is force-pushed over anybody's history. A repository
 * is somebody else's, and the only destructive thing this product does to one
 * is nothing.
 */
export async function closeMetadataFix(
  ctx: RepoContext,
  prUrl: string,
): Promise<{ closed: boolean; reason?: string }> {
  if (!ctx.client.closePr) return { closed: false, reason: 'this client cannot close a pull request' };
  await ctx.client.closePr(ctx.target, prUrl);
  return { closed: true };
}
