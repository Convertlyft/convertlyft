import { createHash } from 'node:crypto';
import { canonicalJson, type EnqueueInput } from '@convertlyft/db';

/**
 * CVL-150 / CRO S5 seam 2 — the bridge from a finding to the approval queue.
 *
 * CVL-256 — NO PRODUCTION CALLER, and CVL-264 is the ticket that ends it. The
 * writing half belongs with the run loop and does not exist, so nothing but
 * this file's own test reaches it. It waits rather than being wired here
 * because a caller that enqueues has to carry the refusals below to the owner
 * instead of swallowing them, and that is a run-loop change, not an import.
 *
 * THE QUEUE HAS NEVER BEEN FED. CVL-119 built `proposals`, the apply path, the
 * revert path and the hash-chained ledger, and `/api/proposals/[id]` serves
 * approve / reject / apply / revert. Nothing in production calls
 * `enqueueProposal` — the only caller in the tree is `scripts/seed-dev-
 * dashboard.ts`. So the whole propose lane terminates in a queue that is
 * structurally empty, which reads from the outside exactly like a queue with
 * nothing to propose.
 *
 * This is the mapping half, and it is deliberately pure: findings in, enqueue
 * inputs out, no database and no clock. The call site that actually writes
 * belongs with the run loop; keeping the decision of WHAT may be proposed
 * separate from the act of writing it is what makes the refusals below
 * testable at all.
 *
 * TIER A SHIPS EMPTY, STRUCTURALLY (reference/safety.md §2). There is no
 * argument to this function that produces an applied change and no field in
 * its output that could carry one. Everything it emits enters the queue as
 * `queued_for_approval` and waits for a person.
 *
 * TWO REFUSALS, BOTH INHERITED FROM `EnqueueInput`'S OWN REASONING:
 *
 *   No revert plan, no proposal. Undo is a promise, not a hope. The plan is
 *   computed at propose time, while we can still see what we are about to
 *   change — afterwards is too late, and an Undo button that cannot restore
 *   the site is worse than no button.
 *
 *   No baseline, no proposal. Without the state as it was, the proposal cannot
 *   be staleness-checked, and applying it means overwriting whatever is there
 *   now, sight unseen.
 *
 * A refusal is returned, never dropped. A finding that cannot be proposed is
 * still something the owner should hear about, and silently omitting it would
 * make a partial queue look like a complete one.
 */

export interface ProposableFinding {
  /** The check that produced it, e.g. `FRC-02`. */
  checkId: string;
  /** The page the change lands on. */
  url: string;
  /** What the owner will read in the queue. */
  title: string;
  /** The change itself, as the apply path will receive it. */
  detail?: unknown;
  /** Vendor/site state as it is right now. */
  baseline?: unknown;
  /** How to put it back. */
  revertPlan?: unknown;
}

export interface RefusedFinding {
  checkId: string;
  url: string;
  reason: string;
}

export interface ProposalPlan {
  enqueue: EnqueueInput[];
  refused: RefusedFinding[];
}

/**
 * The stable identity of "this fix, on this page". `enqueueProposal`
 * supersedes an existing queued row with the same identity, so a nightly run
 * that re-finds the same problem REPLACES its own earlier proposal instead of
 * stacking a second one an owner has to reject twice.
 */
export function fixIdentityOf(checkId: string, url: string): string {
  return `${checkId}:${normalisePath(url)}`;
}

/**
 * Path only, lowercased host, no query or fragment: the same page reached
 * through a tracking parameter is the same page, and two proposals for it
 * would be one change an owner is asked to approve twice.
 */
function normalisePath(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.host.toLowerCase()}${path}`;
  } catch {
    // Not a URL we can parse — use it verbatim rather than guessing, so two
    // findings on the same odd string still collapse to one identity.
    return url.trim();
  }
}

/**
 * Deterministic, so the same finding in tomorrow's run carries the same key.
 * It covers the DETAIL as well as the identity: a proposal to move the form
 * 200px and a proposal to move it 400px are different changes on the same
 * page, and only the second should displace the first as a new key.
 */
export function idempotencyKeyOf(workspaceId: string, fixIdentity: string, detail: unknown): string {
  return createHash('sha256')
    .update(`${workspaceId}\u0000${fixIdentity}\u0000${canonicalJson(detail ?? null)}`)
    .digest('hex')
    .slice(0, 32);
}

export function proposalsFromFindings(
  workspaceId: string,
  runId: string | null,
  findings: readonly ProposableFinding[],
): ProposalPlan {
  const enqueue: EnqueueInput[] = [];
  const refused: RefusedFinding[] = [];
  const seen = new Set<string>();

  for (const finding of findings) {
    const fixIdentity = fixIdentityOf(finding.checkId, finding.url);

    if (finding.revertPlan === undefined || finding.revertPlan === null) {
      refused.push({
        checkId: finding.checkId,
        url: finding.url,
        reason:
          'no revert plan: Undo has to be able to put the page back, and the plan can only be ' +
          'computed now, while we can still see what we would change',
      });
      continue;
    }
    if (finding.baseline === undefined || finding.baseline === null) {
      refused.push({
        checkId: finding.checkId,
        url: finding.url,
        reason:
          'no baseline: without the state as it is now the proposal cannot be staleness-checked, ' +
          'and applying it would overwrite whatever is there, sight unseen',
      });
      continue;
    }
    // Two findings resolving to one identity are one change. Proposing both
    // would ask the owner to approve the same edit twice and would count as
    // two distinct changes in the verdict window.
    if (seen.has(fixIdentity)) {
      refused.push({
        checkId: finding.checkId,
        url: finding.url,
        reason: `duplicate of ${fixIdentity} already proposed in this run`,
      });
      continue;
    }
    seen.add(fixIdentity);

    enqueue.push({
      workspaceId,
      runId,
      fixIdentity,
      title: finding.title,
      detail: finding.detail ?? null,
      baseline: finding.baseline,
      revertPlan: finding.revertPlan,
      idempotencyKey: idempotencyKeyOf(workspaceId, fixIdentity, finding.detail ?? null),
    });
  }

  return { enqueue, refused };
}
