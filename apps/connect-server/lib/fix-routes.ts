/**
 * THE ONE FIX PIPELINE, over HTTP.
 *
 *   GET  /connect/fixes              this workspace's proposals; queued by
 *                                    default, oldest first
 *   GET  /connect/fixes/blocks       the copy-ready blocks of one proposal
 *   POST /connect/fixes/send         drafted -> queued_for_approval
 *   POST /connect/fixes/approve      queued_for_approval -> approved
 *   POST /connect/fixes/dismiss      queued_for_approval -> rejected (+ optional why)
 *   POST /connect/fixes/reopen       rejected -> queued_for_approval
 *   POST /connect/fixes/copied       record one Copy press; the last one applies
 *   POST /connect/fixes/failed       approved/applying -> apply_failed
 *   POST /connect/fixes/retry        apply_failed -> approved, same key
 *
 * 0039 built the queue, the state machine and the hash-chained ledger, and the
 * design audit found it with "no producer, route or apply adapter". These are
 * the routes. The state machine itself stays in `packages/db/src/proposals.ts`
 * — every function there is a guarded UPDATE, so an illegal transition matches
 * zero rows and answers false, and these handlers turn that false into a 409
 * rather than inventing a reason for it.
 *
 * WHICH RIGHT GUARDS WHAT, and the split is the design's (G2-Q31, "Rights,
 * unchanged"), not this file's:
 *
 *   reads                          -> 'member'
 *   send (a draft is a spend's output, and sending it asks for a press)
 *                                  -> 'ai_spend'
 *   approve · dismiss · reopen · copied
 *                                  -> 'repo_write'
 *
 * `repo_write` on `copied` is the one that looks odd and is not. A Copy press
 * is what moves a proposal to `applied` and appends the ledger entry — it IS
 * the apply on a copy-ready site, exactly as opening the PR is on a repo-backed
 * one. Guarding it at `member` would let a reader write the ledger.
 *
 * EVERY PATH IS UNDER /connect/ AND THAT IS LOAD-BEARING. staging/vercel.json
 * rewrites three prefixes and `/connect/:path*` is the only one that reaches
 * this service.
 *
 * EVERY ROUTE CARRIES ITS OWN `requireRole`. There is no service-wide gate in
 * front of this file (docs/DESIGN.md §7.2). A new route added here without
 * that call is open, and its refusal cases belong in `fix-authz.test.ts`.
 *
 * Same contract as the other route families: answers `true` when it handled
 * the request, `false` when the path was not its own.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import {
  PROPOSAL_STATUSES,
  applyProposal,
  approveProposal,
  revertProposal,
  copyBlock,
  getProposal,
  listBlocks,
  listProposals,
  markApplyFailed,
  reopenProposal,
  retryProposal,
  rejectProposal,
  sendForApproval,
  type ProposalStatus,
} from '../../../packages/db/src/proposals.ts';
import type { Authz, RequireRole } from './authz.ts';
// C12: repo-apply parses metadata with the TypeScript compiler, so it loads on the first fix.
import type { RepoContext } from './repo-apply.ts';
const repoApply = () => import('./repo-apply.ts');
import type { ProposalBlockRow, ProposalRow } from '../../../packages/db/src/proposals.ts';

/**
 * S18 — the metadata fix a proposal describes, or null.
 *
 * NULL WHERE ANYTHING IS MISSING, and the caller then does what it did before:
 * releases the blocks and opens no pull request. A proposal with no page URL
 * is not a proposal we can edit a file for, and guessing one from the title is
 * how a fix lands on the wrong page.
 */
function metadataProposalFrom(
  proposal: ProposalRow,
  blocks: readonly ProposalBlockRow[],
): { pageUrl: string; findingId: string; fixIdentity: string; title?: string; description?: string } | null {
  const detail = (proposal.detail ?? {}) as Record<string, unknown>;
  const pageUrl = typeof detail.page_url === 'string' ? detail.page_url : null;
  const findingId = typeof detail.finding_id === 'string' ? detail.finding_id : null;
  if (!pageUrl || !findingId) return null;
  const of = (kind: string) => blocks.find((b) => b.kind === kind)?.content?.trim() || undefined;
  const title = of('title');
  const description = of('meta_description') ?? of('description');
  if (!title && !description) return null;
  return { pageUrl, findingId, fixIdentity: proposal.fix_identity, title, description };
}

export interface FixRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 right-not-held. */
  requireRole: RequireRole;
  /**
   * S18 — the workspace's repository, when it has one.
   *
   * OPTIONAL, AND `null` IS THE ORDINARY CASE. Most sites are not repo-backed,
   * and approval on one of those does exactly what it did before: releases the
   * blocks for the owner to copy. The repo path is an ADDITION to that, not a
   * replacement, so a site with no repository is never worse off.
   */
  repoContext?: (ws: string) => Promise<RepoContext | null>;
  /**
   * S18 — re-run the repository scan and open the pull request for ONE
   * (rule, file) batch, or answer null when that defect is no longer there.
   *
   * A CALLBACK RATHER THAN THE SCANNER ITSELF, because this module has no
   * business holding a GitHub client, a file selector and a file-size budget;
   * `repo-scan-run.ts` already owns all three, and importing it here would put
   * a second copy of "which files do we read" behind an HTTP route.
   */
  rescan?: (
    ws: string,
    ruleId: string,
    path: string,
  ) => Promise<{ result: { opened: boolean; url?: string; reason: string } } | null>;
  /**
   * Task 16 — open the draft pull request an approved "Draft a fix" proposal describes
   * (`openErrorFix` in `error-fix-draft.ts`), on `convertlyft/error-<first 8 hex>`. A callback for the
   * reason `rescan` is one: this module holds no GitHub client.
   */
  errorFix?: (ws: string, proposal: ProposalRow) => Promise<{ opened: boolean; url?: string; reason: string }>;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

/**
 * A real UUID, not 36 characters that look like one.
 *
 * `/^[0-9a-f-]{36}$/` accepts 36 hyphens. That reaches `WHERE id = $1` against
 * a `uuid` column, Postgres raises `invalid input syntax for type uuid`, and
 * the throw escapes to the service boundary as a 502 with a Sentry capture —
 * on every write route here. `server.ts` validates workspaces with exactly
 * this shape two files over.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown): string | null =>
  typeof v === 'string' && UUID_RE.test(v) ? v : null;

/**
 * The sentence for a transition that did not happen.
 *
 * ONE SENTENCE FOR ALL OF THEM, on purpose. "already approved", "already
 * dismissed" and "somebody else moved it" are the same fact to the person
 * reading — the row is not where they last saw it — and telling them which
 * would mean reading the row back and describing a race we did not observe.
 */
const MOVED_ON =
  'That fix is not where it was when this page loaded. Reload to see where it is now.';

export async function handleFixRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: FixRouteDeps,
): Promise<boolean> {
  const path = url.pathname;
  if (!path.startsWith('/connect/fixes')) return false;

  // ── reads ──────────────────────────────────────────────────────────────
  if (req.method === 'GET' && path === '/connect/fixes') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'workspace is required' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // VALIDATED, NOT CAST. `?status=whatever` used to reach the query as a
    // ProposalStatus and answer 200 with an empty list, which reads as "you
    // have none of those" rather than "that is not a status". Same shape as
    // board-routes' `bad_status`.
    const statusParam = url.searchParams.get('status');
    let statuses: ProposalStatus[] | undefined;
    if (statusParam) {
      const asked = statusParam.split(',').filter(Boolean);
      const known = (PROPOSAL_STATUSES as readonly string[]);
      if (asked.some((a) => !known.includes(a))) {
        return json(res, 400, { error: 'bad_status' }), true;
      }
      statuses = asked as ProposalStatus[];
    }
    return json(res, 200, { rows: await listProposals(deps.store, ws, statuses) }), true;
  }

  if (req.method === 'GET' && path === '/connect/fixes/blocks') {
    const ws = deps.workspaceFrom(url, null);
    const proposalId = id(url.searchParams.get('proposal'));
    if (!ws || !proposalId) return json(res, 400, { error: 'workspace and proposal are required' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    return json(res, 200, { rows: await listBlocks(deps.store, ws, proposalId) }), true;
  }

  if (req.method !== 'POST') return false;

  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'workspace is required' }), true;

  // ── send: the one action `ai_spend` owns ───────────────────────────────
  if (path === '/connect/fixes/send') {
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) return refuse(res, authz);
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const moved = await sendForApproval(deps.store, ws, proposalId);
    return json(res, moved ? 200 : 409, moved ? { status: 'queued_for_approval' } : { error: MOVED_ON }), true;
  }

  // ── the rest are `repo_write` ──────────────────────────────────────────
  const authz = await deps.requireRole(req, ws, 'repo_write');
  if (!authz.ok) return refuse(res, authz);

  if (path === '/connect/fixes/approve') {
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const moved = await approveProposal(deps.store, ws, proposalId);
    if (!moved) return json(res, 409, { error: MOVED_ON }), true;
    const blocks = await listBlocks(deps.store, ws, proposalId);

    // Task 16 — AN ERROR FIX OPENS ITS DRAFT PULL REQUEST, through `applyProposal` like every repo lane
    // below. Ahead of `repoContext` on purpose: that reads up to 200 files to find a route, and this
    // lane needs the client alone. A refusal THROWS, so a fix that opened nothing is never `applied`.
    const errorFix = deps.errorFix ? await getProposal(deps.store, ws, proposalId) : null;
    if (errorFix && (errorFix.detail as { source?: unknown } | null)?.source === 'error_fix') {
      // The lane's own sentence travels back beside the state (fix round 1): `vendor_failed` alone does
      // not tell the owner that a draft already exists, or that the file moved, or what to do next.
      let refusal: string | null = null;
      const outcome = await applyProposal(deps.store, ws, proposalId, {
        readState: async () => null,
        mutate: async () => {
          const result = await deps.errorFix!(ws, errorFix);
          if (!result.opened && !result.url) {
            refusal = result.reason;
            throw new Error(`the repository lane refused this fix: ${result.reason}`);
          }
          return result;
        },
      });
      return json(res, 200, {
        status: outcome.ok ? 'applied' : 'approved',
        blocks,
        repo: outcome.ok ? outcome.result : { refused: outcome.reason, ...(refusal ? { reason: refusal } : {}) },
      }), true;
    }

    // S18 — ON A REPO-BACKED SITE, APPROVAL OPENS THE PULL REQUEST.
    //
    // Through `applyProposal`, not around it: the queue's own flow owns the
    // lock, the state machine and the ledger row, and a second path to
    // `applied` would be a second answer to "did this happen".
    //
    // A REFUSAL IS NOT AN ERROR ON THIS ROUTE. The approval itself succeeded —
    // the blocks are released and the owner can paste them — and the repo lane
    // is the extra. Reporting 500 because we could not find a route file would
    // undo an approval that worked, so the outcome is reported beside the
    // blocks and the owner is told which one he got.
    const repo = deps.repoContext ? await deps.repoContext(ws) : null;
    if (repo) {
      const proposal = await getProposal(deps.store, ws, proposalId);
      const detail = (proposal?.detail ?? {}) as Record<string, unknown>;

      // ── a repo-scan finding: recompute the patch and open its batch ──────
      //
      // THE PATCH IS RECOMPUTED, NOT REPLAYED. `draftsFromRepoScan` stores the
      // rule and the file and deliberately not the bytes: a patch computed a
      // week ago against a file somebody has since edited is a patch against a
      // file that no longer exists, and `openFixPr`'s own rule is that the
      // `before` comes from the base branch and never from the caller. So the
      // scanner runs over the repository as it stands and this takes the batch
      // for that (rule, file) — or finds none, which means the defect is
      // already fixed and there is nothing to propose.
      if (proposal && detail.source === 'repo_scan' && deps.rescan) {
        const rule = typeof detail.rule_id === 'string' ? detail.rule_id : null;
        const file = typeof detail.path === 'string' ? detail.path : null;
        if (rule && file) {
          const outcome = await applyProposal(deps.store, ws, proposalId, {
            readState: async () => null,
            mutate: async () => {
              const batch = await deps.rescan!(ws, rule, file);
              if (!batch) {
                throw new Error('this defect is no longer in the file, so there is nothing to propose');
              }
              if (!batch.result.opened && !batch.result.url) {
                throw new Error(`the repository lane refused this fix: ${batch.result.reason}`);
              }
              return batch.result;
            },
          });
          return json(res, 200, {
            status: outcome.ok ? 'applied' : 'approved',
            blocks,
            repo: outcome.ok ? outcome.result : { refused: outcome.reason },
          }), true;
        }
      }

      const fix = proposal ? metadataProposalFrom(proposal, blocks) : null;
      if (fix) {
        const outcome = await applyProposal(deps.store, ws, proposalId, {
          readState: async () => null,
          mutate: async () => {
            const applied = await (await repoApply()).applyMetadataFix(repo, fix);
            // `applyProposal` records whatever this returns and lands
            // `applied`; a refusal has to THROW, or a proposal that opened no
            // pull request would be recorded as one that did.
            if (!('applied' in applied)) {
              throw new Error(`the repository lane refused this fix: ${JSON.stringify(applied)}`);
            }
            return applied;
          },
        });
        return json(res, 200, {
          status: outcome.ok ? 'applied' : 'approved',
          blocks,
          repo: outcome.ok ? outcome.result : { refused: outcome.reason },
        }), true;
      }
    }

    // The blocks are released by the approval itself. Returning them saves the
    // browser a second round trip for the thing it is about to render.
    return json(res, 200, { status: 'approved', blocks }), true;
  }

  if (path === '/connect/fixes/dismiss') {
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    // The why is optional and is the owner's own words. It is stored as given
    // and read by the agent the following week; it is never rendered back to
    // them as our reason for anything.
    const why = typeof body?.why === 'string' && body.why.trim() !== '' ? body.why.trim() : undefined;
    const moved = await rejectProposal(deps.store, ws, proposalId, why);
    return json(res, moved ? 200 : 409, moved ? { status: 'rejected' } : { error: MOVED_ON }), true;
  }

  if (path === '/connect/fixes/reopen') {
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const moved = await reopenProposal(deps.store, ws, proposalId);
    return json(res, moved ? 200 : 409, moved ? { status: 'queued_for_approval' } : { error: MOVED_ON }), true;
  }

  if (path === '/connect/fixes/copied') {
    const blockId = id(body?.block);
    if (!blockId) return json(res, 400, { error: 'block is required' }), true;
    const out = await copyBlock(deps.store, ws, blockId);
    // `ok: false` is a block that is not this workspace's, or one nobody has
    // approved yet. Both are "not yours to copy", and saying which would
    // answer whether a block id exists in another tenant.
    if (!out.ok) return json(res, 409, { error: MOVED_ON }), true;
    return json(res, 200, { applied: out.applied }), true;
  }

  if (path === '/connect/fixes/failed') {
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const moved = await markApplyFailed(deps.store, ws, proposalId);
    return json(res, moved ? 200 : 409, moved ? { status: 'apply_failed' } : { error: MOVED_ON }), true;
  }

  if (path === '/connect/fixes/withdraw') {
    // S18 — WITHDRAW: applied -> reverting -> reverted, and the pull request
    // closes.
    //
    // Through `revertProposal` rather than a status update, for the same
    // reason approval goes through `applyProposal`: the flow owns the lock,
    // the in-flight state and the ledger row, and a second path to `reverted`
    // would be a second answer to whether the undo happened.
    //
    // CLOSE, NOT DELETE. The branch stays, so the owner can still read what
    // was proposed, and nothing is force-pushed over anybody's history. A
    // repository is somebody else's, and the only destructive thing this
    // product does to one is nothing.
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const repo = deps.repoContext ? await deps.repoContext(ws) : null;
    const proposal = await getProposal(deps.store, ws, proposalId);
    if (!proposal) return json(res, 409, { error: MOVED_ON }), true;
    const prUrl = typeof (proposal.apply_result as { url?: unknown } | null)?.url === 'string'
      ? (proposal.apply_result as { url: string }).url
      : null;
    const outcome = await revertProposal(deps.store, ws, proposalId, {
      readState: async () => null,
      mutate: async () => {
        // NOTHING TO CLOSE IS NOT A FAILURE. A proposal applied by the owner
        // pasting blocks has no pull request, and its withdrawal is the state
        // change alone — refusing it because there was no PR would strand the
        // row in `applied` for ever.
        if (!repo || !prUrl) return { closed: false, reason: 'there was no pull request to close' };
        const closed = await (await repoApply()).closeMetadataFix(repo, prUrl);
        if (!closed.closed) throw new Error(closed.reason ?? 'the repository would not close it');
        return closed;
      },
    });
    return json(res, outcome.ok ? 200 : 409, outcome.ok
      ? { status: 'reverted', repo: outcome.result }
      : { error: MOVED_ON, reason: outcome.reason }), true;
  }

  if (path === '/connect/fixes/retry') {
    // The ticket's "Retry with the same key". `apply_failed` used to be
    // terminal — the key was kept and nothing could move the row back to
    // `approved`, so every retry answered illegal_state forever.
    const proposalId = id(body?.proposal);
    if (!proposalId) return json(res, 400, { error: 'proposal is required' }), true;
    const moved = await retryProposal(deps.store, ws, proposalId);
    return json(res, moved ? 200 : 409, moved ? { status: 'approved' } : { error: MOVED_ON }), true;
  }

  return false;
}
