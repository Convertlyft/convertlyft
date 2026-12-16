import { createHash } from 'node:crypto';
import { installSnippet } from './snippet.ts';
import { isRefused, planSnippetInstall, type SnippetPlacement } from './snippet-inject.ts';
import { openFixPr, type PullRequestClient, type RepoTarget } from './repo-pr.ts';
import type { RepoFile } from './reports/repo-framework.ts';
import type { FunnelTemplate } from './snippet.ts';

/**
 * CVL-15 seam 3 — the interface CVL-16 (Shopify) and CVL-17 (GitLab) implement
 * next, and the first thing pushed through it.
 *
 * WHY AN INTERFACE FOR ONE IMPLEMENTATION. Normally that is the abstraction
 * this codebase refuses. Here it is the ticket's deliverable and there are two
 * named consumers already sized on the board — and the shapes genuinely differ:
 * a Git target opens a pull request a human merges, a Shopify target writes to
 * an unpublished duplicate theme the owner previews and publishes. What they
 * share is exactly this: given a change, do the safe thing and hand back
 * somewhere the owner can look.
 *
 * NOTHING HERE APPLIES ANYTHING. `push` opens a DRAFT pull request. The person
 * merges it. That is the product promise on every surface that mentions this,
 * and it is why `push` can be called without an approval queue behind it while
 * an apply cannot.
 */

/** The only change this seam knows how to make today. */
export interface SnippetInstallChange {
  kind: 'snippet_install';
  /** From the workspace row. Never composed from anything a scanner supplied. */
  publicKey: string;
  template: FunnelTemplate | null;
}

export type DeployChange = SnippetInstallChange;

export type PushStatus =
  /** A new draft pull request. */
  | 'opened'
  /** The same change was already pushed. The URL is the one that exists. */
  | 'already_open'
  /** We would not, and said why in `reason`. Never a throw. */
  | 'refused';

export interface PushResult {
  status: PushStatus;
  /** Absent on `refused`, and on `already_open` when the target cannot look a
   *  pull request up by branch — see `PullRequestClient.findPr`. */
  url?: string;
  /** Plain words. Goes in front of an owner, so it never carries a vendor
   *  string or a stack. */
  reason: string;
  /** Present when something opened: where the tag actually landed, so a
   *  caller can surface the flag rather than reading the PR body for it. */
  placement?: SnippetPlacement;
}

export interface DeployTarget {
  readonly kind: 'git';
  push(change: DeployChange): Promise<PushResult>;
}

/**
 * The change's identity, and therefore the branch's.
 *
 * `(workspace, change-hash)` is the ticket's idempotency key. The workspace is
 * in the hash rather than beside it because the branch name is the only thing
 * [removed when published: a note that named a real site or a private business detail]
 * repository are two different changes and must not collide on one branch.
 *
 * The FILE is in the hash too. If the repo moved its layout between two
 * pushes, the patch is a different patch and deserves its own pull request
 * rather than silently reporting the old one as done.
 */
export function changeHash(workspaceId: string, change: DeployChange, path: string): string {
  return createHash('sha256')
    .update(JSON.stringify([workspaceId, change.kind, change.publicKey, path]), 'utf8')
    .digest('hex')
    .slice(0, 12);
}

export interface GitTargetOptions {
  client: PullRequestClient;
  target: RepoTarget;
  workspaceId: string;
  /** The repository as it stands. The caller reads it; this module never
   *  crawls, so a test needs no network and no fixture repo. */
  files: readonly RepoFile[];
}

const TITLE = 'Add the Convertlyft tag';

/**
 * A deploy target backed by a Git host, through the `PullRequestClient` CVL-93
 * built. Reused, not reimplemented: `openFixPr` already reads each file from
 * the base branch itself (never from the caller), runs the CVL-88 diff guard,
 * refuses on anything but `allow`, and treats an existing branch as "already
 * done" — which is the whole of the idempotency this ticket asks for, once the
 * branch name carries the change hash.
 */
export function gitTarget(opts: GitTargetOptions): DeployTarget {
  return {
    kind: 'git',
    async push(change: DeployChange): Promise<PushResult> {
      const snippet = installSnippet(change.publicKey, change.template);
      const plan = planSnippetInstall(opts.files, snippet);
      if (isRefused(plan)) return { status: 'refused', reason: plan.refused };

      const key = `snippet-${changeHash(opts.workspaceId, change, plan.path)}`;
      const body =
        `${plan.note}\n\n` +
        'This one line loads the Convertlyft tag. It records what people do on your ' +
        'site and changes nothing about the page — no styles, no content, no checkout ' +
        'behaviour. Nothing starts recording until you merge.';

      const result = await openFixPr(
        opts.client,
        opts.target,
        'snippet-install',
        // `checkId` and `url` are the provenance line CVL-88 requires on every
        // proposed change. This change came from the owner connecting a repo,
        // not from a scanner finding, and the line says so rather than naming
        // a check that never ran.
        { checkId: 'connect-snippet-install', url: opts.target.siteOrigin },
        key,
        TITLE,
        body,
        [{ path: plan.path, content: plan.content }],
      );

      if (result.opened) {
        return {
          status: 'opened',
          url: result.url!,
          reason: 'draft pull request opened',
          placement: plan.placement,
        };
      }
      if (result.reason === 'a pull request for this fix is already open') {
        const existing = await opts.client.findPr?.(opts.target, `convertlyft/${key}`);
        return {
          status: 'already_open',
          ...(existing ? { url: existing.url } : {}),
          reason: 'this change was already pushed',
          placement: plan.placement,
        };
      }
      // A guard refusal. `openFixPr`'s reason already names the rule and the
      // path; it is written for a person and carries no vendor string.
      return { status: 'refused', reason: result.reason };
    },
  };
}
