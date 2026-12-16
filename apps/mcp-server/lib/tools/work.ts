/**
 * The tools that answer questions about WHAT WE DECIDED — the board, the
 * proposals queue, and the workspace's own memory.
 *
 * `cvl_remember` is the ONLY tool in this catalogue that writes, and the only
 * one demanding a write scope. That is not an accident of what got finished: it
 * is the same single-write allowlist the archive shipped, kept at one entry.
 * The three other write scopes in the vocabulary (`changes:write`,
 * `proposals:write`, `operator:run`) have no tool and no route here, because
 * the composers that performed them did not come across in this port. A door
 * that accepted a scope it cannot act on is a door that lies.
 */
import {
  MEMORY_KINDS,
  RECALL_LIMIT,
  recallMemory,
  rememberMemory,
  type MemoryKind,
} from '../../../../packages/db/src/agent-memory';
import { listProposals } from '../../../../packages/db/src/proposals';
import { PROPOSAL_STATUSES, type ProposalStatus } from '../../../../packages/db/src/proposals';
import { ToolFailure, readLimit, spec, type McpTool } from '../registry';

/**
 * THE TWO STORED VOCABULARIES OF THIS FILE, AS WORDS A SENTENCE CAN HOLD.
 *
 * Ask cites the proposal's status and a memory row's kind, and a citation is
 * quoted VERBATIM — so the sheet was handing a narration `queued_for_approval`
 * to use as a noun. That is the same
 * defect as the bare "no" measured on staging (see `TAG_WORDS` in core.ts and
 * `ask-metrics.ts`), with a stored enum as the source instead of a boolean.
 *
 * The words are published HERE, beside the reader that read the column,
 * because a phrase composed in the citation layer would be that layer writing
 * owner-facing copy about a state it never measured. The enum stays in the
 * payload: it is what `keepFields` keeps and what a caller branches on.
 *
 * EVERY PHRASE SLOTS AFTER "is". "…is waiting for your approval". A whole clause with a full stop is right for a panel and
 * wrong for the middle of somebody else's sentence.
 *
 * NOTHING HERE INVENTS A STATE. The queue's ten states are `proposals.ts`'s. A
 * phrase for a state that does not exist would be a claim about a capability the
 * product does not have. (The board's words left with cvl_board_list, CVL-1062.)
 */
export const PROPOSAL_WORDS: Record<ProposalStatus, string> = {
  // S17. Written, not yet sent — the agent's own draft. Said as a state the
  // owner has not been asked about, because that is what it is.
  drafted: 'drafted, not yet sent to you',
  queued_for_approval: 'waiting for your approval',
  approved: 'approved and waiting to be applied',
  applying: 'being applied now',
  applied: 'applied',
  apply_failed: 'stopped, because applying it failed',
  rejected: 'turned down',
  superseded: 'replaced by a newer change',
  reverting: 'being undone now',
  reverted: 'undone',
  revert_failed: 'stopped, because undoing it failed',
};

/** The four kinds, in the words `cvl_remember`'s own refusal already uses: a
 *  finding is a claim about measured data, a decision is a choice somebody
 *  made, a preference is a rule to respect, a question is unanswered. */
/** CVL-649 S5.3: a recalled row's evidence in words (Ask's citation sheet says the swept one with production's rows). */
export const RECALL_EVIDENCE_WORDS = {
  swept: 'its evidence has since been swept',
  onFile: 'its evidence is still on file',
  none: 'needs no evidence',
} as const;

export const MEMORY_WORDS: Record<MemoryKind, string> = {
  finding: 'a claim about the data',
  decision: 'a decision',
  preference: 'a preference',
  question: 'an open question',
};

export const proposalsList: McpTool = {
  ...spec('cvl_proposals_list'),
  async run(ctx, args) {
    const asked = typeof args.status === 'string' ? args.status : null;
    if (asked !== null && !PROPOSAL_STATUSES.includes(asked as never)) {
      throw new ToolFailure(
        `no proposal status called ${asked}. The statuses are: ${PROPOSAL_STATUSES.join(', ')}.`,
        { code: 'bad_argument', argument: 'status', allowed: [...PROPOSAL_STATUSES] },
      );
    }
    const rows = await listProposals(
      ctx.db,
      ctx.workspaceId,
      asked ? [asked as (typeof PROPOSAL_STATUSES)[number]] : undefined,
    );
    return {
      evidence: 'indexed',
      status: asked ?? 'queued_for_approval',
      count: rows.length,
      // The four opaque JSON columns (`detail`, `baseline`, `revert_plan`,
      // `applied_state`) are NOT returned. They hold vendor payloads and page
      // snapshots — unbounded, and the reason the archive needed a response
      // budget at all. A caller that needs one asks the dashboard.
      proposals: rows.map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        // The same state in words a sentence can carry. See PROPOSAL_WORDS.
        state: PROPOSAL_WORDS[r.status],
        fix_identity: r.fix_identity,
        run_id: r.run_id,
        owner_note: r.owner_note,
        state_entered_at: r.state_entered_at,
      })),
    };
  },
};

/** "kept today", "kept 3 days ago" — an age a sentence can carry. */
export function ageWords(createdAt: string, now: number = Date.now()): string {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return 'kept at an unknown time';
  const days = Math.max(0, Math.floor((now - then) / 86_400_000));
  if (days === 0) return 'kept today';
  if (days === 1) return 'kept yesterday';
  return `kept ${days} days ago`;
}

export const recall: McpTool = {
  ...spec('cvl_recall'),
  async run(ctx, args) {
    const kind = typeof args.kind === 'string' ? args.kind : undefined;
    if (kind !== undefined && !MEMORY_KINDS.includes(kind as MemoryKind)) {
      throw new ToolFailure(`no memory kind called ${kind}. The kinds are: ${MEMORY_KINDS.join(', ')}.`, {
        code: 'bad_argument',
        argument: 'kind',
        allowed: [...MEMORY_KINDS],
      });
    }
    const result = await recallMemory(ctx.db, ctx.workspaceId, {
      kind: kind as MemoryKind | undefined,
      since: typeof args.since === 'string' ? args.since : null,
      limit: readLimit(args, RECALL_LIMIT, RECALL_LIMIT),
    });
    return {
      evidence: 'indexed',
      total: result.total,
      returned: result.returned,
      limit: result.limit,
      // `receipt_stale` travels with every row and is the reason this is
      // `indexed` rather than `measured`: a finding here is what somebody
      // concluded, and when the receipt behind it has been swept the row says
      // so instead of the number passing as still checkable.
      //
      // `noted` rides beside `kind` for the same reason `state` rides beside a
      // status: the kind is a stored token and the citation is quoted verbatim.
      // AGE AND EVIDENCE, IN WORDS (T3.4). Both are facts the model could not
      // see: a decision from yesterday and a finding from a month ago read the
      // same, and a finding whose receipt or turn was swept read as checkable.
      // Words rather than a boolean or a count, because a text citation over
      // a boolean renders as a bare "no" — the 2026-08-30 defect.
      rows: result.rows.map((r) => ({
        ...r,
        noted: MEMORY_WORDS[r.kind],
        age: ageWords(r.created_at),
        evidence: r.receipt_stale || r.turn_stale
          ? RECALL_EVIDENCE_WORDS.swept
          : r.receipt_id || r.turn_id
            ? RECALL_EVIDENCE_WORDS.onFile
            : RECALL_EVIDENCE_WORDS.none,
      })),
    };
  },
};

export const remember: McpTool = {
  ...spec('cvl_remember'),
  // The id is what a caller needs to refer to this row afterwards, so a
  // narrowed write cannot drop it. This is the exact defect `keepFields` exists
  // for: the archive measured a write tool returning everything except the one
  // handle its undo took.
  async run(ctx, args) {
    const kind = typeof args.kind === 'string' ? args.kind : '';
    if (!MEMORY_KINDS.includes(kind as MemoryKind)) {
      throw new ToolFailure(
        `cvl_remember needs a kind, one of: ${MEMORY_KINDS.join(', ')}. The kind finding is a claim about measured data; a decision is a choice somebody made; a preference is a rule to respect; a question is something nobody has answered.`,
        { code: 'bad_argument', argument: 'kind', allowed: [...MEMORY_KINDS] },
      );
    }
    const result = await rememberMemory(ctx.db, {
      workspaceId: ctx.workspaceId,
      kind: kind as MemoryKind,
      statement: typeof args.statement === 'string' ? args.statement : '',
      receiptId: typeof args.receipt_id === 'string' ? args.receipt_id : null,
      // Ask's evidence chain (0152): the ledger resolves both for this workspace.
      turnId: typeof args.turn_id === 'string' ? args.turn_id : null,
      citationKey: typeof args.citation_key === 'string' ? args.citation_key : null,
      // Backlog 108: `from` / `to`, the names every other tool uses; the old
      // `window_from` / `window_to` are still read.
      windowFrom: typeof args.from === 'string' ? args.from : typeof args.window_from === 'string' ? args.window_from : null,
      windowTo: typeof args.to === 'string' ? args.to : typeof args.window_to === 'string' ? args.window_to : null,
    });
    if (!result.ok) {
      // The db module already wrote a refusal aimed at a model — the one about
      // a finding needing a receipt names the two ways forward. Passing it
      // through unchanged is what keeps one wording of one rule.
      throw new ToolFailure(result.error, { code: result.code });
    }
    return { evidence: 'indexed', id: result.id, kind, noted: MEMORY_WORDS[kind as MemoryKind] };
  },
};
