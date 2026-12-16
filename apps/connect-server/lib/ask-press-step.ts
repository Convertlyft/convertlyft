import { createHash, randomBytes } from 'node:crypto';
import type { StepHandler } from '../../../packages/db/src/ask-worker.ts';
import type { StepResult } from '../../../packages/db/src/ask-runner.ts';
import type { CredentialStore } from '../../../packages/db/src/ask-step-credential.ts';
import { mcpDoorConfig, mcpOrigin, mcpToolCall, type ToolCallAnswer } from '../../../packages/db/src/ask-mcp-door.ts';
import { argsDigest, canonical, writesOf } from '../../../packages/db/src/ask-tool-gate.ts';
import { ASK_NOT_CHANGED, ASK_PRESS } from '../../../packages/db/src/owner-words.ts';

/**
 * CVL-770 item 5 (S24) S3a: THE PRESS STEP. The owner pressed Apply on a card (0560's ask_press_card queued this step on
 * a new apply turn); this runs the card's one call, with no model call, ever (design §5.3):
 *   0. ASK_PRESS_LIVE must be '1' on ask-worker (Rev 2 kill switch, the Orch's flip): otherwise refused press_off.
 *   1. Stop first: a cancelled apply turn finishes the press cancelled, nothing minted.
 *   2. ask_mint_press_credential: the card's tool, args, digest and writes, and a press token bound to them. Its refusals
 *      settle the press themselves (seat, stale, expired, mismatch); `already_sent` (an attempt after a worker died
 *      mid-call) finishes unknown.
 *   3. M3: the stored args are re-read into their digest and the writes the card showed; any difference is card_mismatch.
 *   4. Stop again. Then exactly one call through the live door (S2's choke point checks and spends the token there).
 *   5. ok → applied. A refusal from the tool or the door (a 4xx, after the spend too) → refused with its code. The door
 *      unreached, a 5xx or the deadline → unknown: the call may have reached the tool.
 * Every exit runs ask_finish_press, which also revokes the token (0560).
 */
const SEAT_CODES = new Set(['right_removed', 'seat_removed', 'account_suspended', 'ask_right_removed', 'owner_role_required',
  'member_cannot_write', 'creator_not_member']);

/**
 * A refusal known to come BEFORE the tool ran (Orch's pass on #2158, MEDIUM 1): the choke point's and auth's 401/403, a
 * JSON-RPC refusal of the call itself, and the tool's own isError answer. Anything else (an answer the worker cannot
 * read, a JSON-RPC error after dispatch such as -32603, any other status) may follow a write: unknown, which keeps what
 * the card showed. `refused` must never be said of a change that may have run.
 */
const BEFORE_RUN_RPC = new Set(['unknown_tool', 'invalid_arguments']);
function refusedBeforeRun(r: Extract<ToolCallAnswer, { ok: false }>): boolean {
  return r.via === 'tool' || (r.via === 'http' && (r.status === 401 || r.status === 403))
    || (r.via === 'rpc' && BEFORE_RUN_RPC.has(r.dataCode ?? ''));
}

type Minted = {
  token_row: string | null; expires_at: string | Date | null; card_id: string | null; tool: string | null;
  args: Record<string, unknown> | null; args_digest: string | null; writes: unknown; refused: string | null;
};

/** The apply turn's answer for how a press ended, in ASK_PRESS's words. */
export function pressLine(tool: string, state: 'applied' | 'refused' | 'unknown' | 'cancelled' | 'expired', code: string | null): string {
  const change = (ASK_NOT_CHANGED as Record<string, string>)[tool] ?? ASK_NOT_CHANGED.anyChange;
  if (state === 'applied') return ASK_PRESS.applied.replace('{change}', change);
  if (state === 'cancelled') return ASK_PRESS.stopped;
  if (state === 'expired') return ASK_PRESS.expired;
  // After `already_sent` the mint names no tool (and this role cannot read the card): the place any change shows.
  if (state === 'unknown') return ASK_PRESS.unknown.replace('{place}', (ASK_PRESS.place as Record<string, string>)[tool] ?? ASK_PRESS.place.anyChange);
  if (code === 'press_off') return ASK_PRESS.pressOff;
  if (code === 'press_stale') return ASK_PRESS.stale;
  if (code !== null && SEAT_CODES.has(code)) return ASK_PRESS.noSeat;
  return ASK_PRESS.refused;
}

/** The writes a card showed, compared by content: jsonb reorders keys, so each list is read sorted by its unique field. */
function sameWrites(a: unknown, b: unknown): boolean {
  const norm = (w: unknown) => (Array.isArray(w) ? JSON.stringify(canonical([...w].sort((x, y) => String(x?.field).localeCompare(String(y?.field))))) : null);
  return norm(a) !== null && norm(a) === norm(b);
}

export function pressStep(
  env: Record<string, string | undefined>,
  db: CredentialStore,
  opts: { fetchImpl?: typeof fetch; now?: () => Date } = {},
): StepHandler {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  return async (step, ctx) => {
    const { stepId, leaseOwner, attempt } = ctx.lease;
    let minted = false;
    try {
      return await run();
    } catch (error) {
      // Orch's pass on #2158 (MEDIUM 2): a throw (a database error in a read, the mint or the finish) still settles the
      // press, best effort: unknown once a token was minted (the call may have left), else refused. Then it fails the step.
      await db.query('select ask_finish_press($1, $2, $3, $4, $5)', [stepId, leaseOwner, attempt, minted ? 'unknown' : 'refused', 'worker_error'])
        .catch(() => undefined);
      throw error;
    }

    async function run(): Promise<StepResult> {
      let tool = typeof step.input.tool === 'string' ? step.input.tool : '';
      // ask_finish_press on every exit: it revokes the token, and does nothing to a press already final (0560).
      // #2245's review: the apply turn's step line (ASK_PRESS.applyStep, GLOSSARY) is written at settle and only for a
      // change that was applied. Never while it runs: the pane keeps a label once shown and ticks a finished step Done,
      // so a refused press would end "✓ Done Applying…". While it runs, the card itself says Applying….
      const end = async (state: 'applied' | 'refused' | 'unknown' | 'cancelled' | 'expired', code: string | null): Promise<StepResult> => {
        await db.query('select ask_finish_press($1, $2, $3, $4, $5)', [stepId, leaseOwner, attempt, state, code]);
        const change = (ASK_NOT_CHANGED as Record<string, string>)[tool] ?? ASK_NOT_CHANGED.anyChange;
        const visible = state === 'applied' ? { label: ASK_PRESS.applyStep.replace('{change}', change) } : null;
        return { outcome: 'ok', answer: pressLine(tool, state, code), visible, output: { press: { state, code } } };
      };
      const stopped = async () =>
        (await db.query<{ run_state: string | null }>('select run_state from ask_turns where id = $1', [step.turn_id]))[0]?.run_state === 'cancelled';

      if (env.ASK_PRESS_LIVE !== '1') return end('refused', 'press_off');
      if (await stopped()) return end('cancelled', 'stopped');

      const tokenId = randomBytes(6).toString('hex');
      const secret = randomBytes(32).toString('hex');
      const [m] = await db.query<Minted>('select * from ask_mint_press_credential($1, $2, $3, $4, $5)',
        [stepId, leaseOwner, attempt, tokenId, createHash('sha256').update(secret, 'utf8').digest('hex')]);
      if (!m || m.refused || !m.tool || !m.args || !m.args_digest || !m.expires_at) {
        const code = m?.refused ?? 'no_answer';
        // Attempt 2 after a worker died mid-call: the call may have left, so the outcome is unknown.
        if (code === 'already_sent') return end('unknown', code);
        // Orch's pass on #2158: a card already final (an earlier attempt finished it, or the chat closed it) is not
        // re-settled, and this worker cannot read which way it ended: its answer never says it was not applied.
        if (code === 'not_pressed') return { outcome: 'ok', answer: pressLine(tool, 'unknown', code), visible: null, output: { press: { state: 'final', code } } };
        // The mint settles the refusals it names (finishing again changes nothing); an expiry reads as expired.
        return end(code === 'press_expired' ? 'expired' : 'refused', code);
      }
      tool = m.tool;
      minted = true;
      // M3: what is sent is what the card showed, re-read from the stored row.
      if (argsDigest(m.tool, m.args) !== m.args_digest || !sameWrites(writesOf(m.args), m.writes)) {
        return end('refused', 'card_mismatch');
      }
      if (await stopped()) return end('cancelled', 'stopped');

      const origin = mcpOrigin(mcpDoorConfig(env).mcpUrl);
      if (!origin) return end('refused', 'no_door');
      const timeoutMs = Math.max(1_000, new Date(m.expires_at).getTime() - now().getTime());
      const r = await mcpToolCall({
        origin, workspaceId: ctx.authority.workspaceId, bearer: `cvl_pat_${tokenId}_${secret}`, tool: m.tool, args: m.args,
        id: 1, timeoutMs, signal: ctx.signal, fetchImpl,
      });
      if (r.ok) return end('applied', null);
      return end(refusedBeforeRun(r) ? 'refused' : 'unknown', r.via === 'rpc' ? r.dataCode ?? r.code : r.code);
    }
  };
}
