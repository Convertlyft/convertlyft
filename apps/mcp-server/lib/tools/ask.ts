/**
 * cvl_ask — TALK TO THE AGENT, through the API and MCP doors.
 *
 * The same turn engine the chat runs: ledger gate, router, readings, skills,
 * the citation gate on every token, the stored row. `executeTurn` is one
 * function shared with the HTTP chat route, so the two doors cannot drift —
 * an API caller gets exactly the answer the owner's own chat would have got,
 * refusals and limits included.
 *
 * SCOPE `operator:run`, deliberately: a turn SPENDS — two model calls against
 * the workspace's daily ceiling — and `isWriteScope` counts operator:run as a
 * write, so the demo token can never talk money away and no receipt tries to
 * attach to a spend. The workspace is the CREDENTIAL'S workspace, never the
 * body's: a token bound to one site asks about that site, full stop.
 *
 * NOT ON ASK'S OWN ALLOWLIST. The router cannot pick cvl_ask, so the agent
 * cannot recurse into itself and bill a second turn to answer the first.
 */
import { ToolFailure, spec, type McpTool } from '../registry';

/**
 * LAZY, AND LOAD-BEARING. A static import here closes a cycle — catalogue →
 * this file → ask-turn → ask-tools → catalogue — and ESM resolves that by
 * initialising THIS module before `catalogue.TOOLS` exists, which shipped a
 * 500 on the first request. The turn engine loads on first call instead; the
 * module graph stays a tree.
 */
async function engine() {
  const [{ executeTurn }, { resolveEnv }] = await Promise.all([
    import('../../../connect-server/lib/ask-turn.ts'),
    import('../../../connect-server/lib/config.ts'),
  ]);
  return { executeTurn, resolveEnv };
}

const MAX_QUESTION = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A frame sink that keeps the frames and streams nothing — the API door
 *  answers once, whole. Same interface the HTTP sink exposes. */
function collector() {
  const frames: Array<{ event: string; data: unknown }> = [];
  return {
    frames,
    send(event: string, data: unknown): void {
      frames.push({ event, data });
    },
    close(): void {},
  };
}

export const ask: McpTool = {
  ...spec('cvl_ask'),
  async run(ctx, args) {
    const question = typeof args.question === 'string' ? args.question.trim() : '';
    if (question === '' || question.length > MAX_QUESTION) {
      throw new ToolFailure('question must be a non-empty string of at most 2,000 characters.', {
        code: 'bad_question',
      });
    }
    const conversationId =
      typeof args.conversation_id === 'string' && UUID_RE.test(args.conversation_id)
        ? args.conversation_id
        : null;

    const { executeTurn, resolveEnv } = await engine();
    const out = collector();
    const outcome = await executeTurn(
      // The same env resolution the connect service boots with: process.env
      // first, the credentials file underneath. No key → the turn answers
      // with its own honest defer-to-router shape, not a crash.
      { env: resolveEnv(), store: ctx.db, fetchImpl: fetch },
      // THE CREDENTIAL'S WORKSPACE. A body-supplied ws is not an input here.
      // `entry: 'mcp'` IS SET HERE, BY THE SERVER, AND REFUSED FROM A BROWSER
      // (ask-door.ts). D13a's share of days that touch Ask counts questions a
      // PERSON asked, so a machine-door turn has to be distinguishable from
      // one — and NULL could not do it, because NULL already means "saved
      // before recording began".
      // WHO IS ASKING (SEC, 2026-10-16): the token's creator's seat, and the
      // scopes this token may exercise — so a write the turn picks is held to
      // the same right and scope it would need on this door, not to `[]`.
      { ws: ctx.workspaceId, question, conversationId, surface: null, entry: 'mcp', authority: { membership: ctx.seat ?? null, scopes: ctx.scopes } },
      out,
    );
    if (outcome.kind === 'no_such_thread') {
      throw new ToolFailure('conversation_id names no thread in this workspace.', { code: 'no_such_thread' });
    }
    // The prose is model-written over measured citations; said as such.
    return { evidence: 'modelled', ...outcome.payload };
  },
};
