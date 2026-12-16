import { getDb } from '@convertlyft/db';
import { resolvePrincipal } from '../../../lib/principal';
import { authErrorResponse } from '../../../lib/auth';
import { assertSameOrigin } from '../../../lib/same-origin';
import type { PgDriver } from '../../../../../packages/db/src/driver';
import { ASK_OFF, askEnabled } from '../../../../../packages/db/src/ask-switch';

/**
 * POST /api/ask — ONE TURN WITH THE AGENT, through the API door.
 *
 * Measured on production 2026-09-01: this path answered 404 while the chat
 * ran `executeTurn` and the MCP door — after the catalogue bridge — ran the
 * same engine as `cvl_ask`. This is the REST twin of that tool: the same
 * turn, the same ledger gate in front of any spend, the same citation gate on
 * every token, the same `ask_turns` row. Three doors, one engine, so none can
 * drift from the others.
 *
 * SCOPE `operator:run`, as the tool demands: a turn SPENDS — two model calls
 * against the workspace's daily ceiling — and `isWriteScope` counts it as a
 * write, so the demo token can never talk money away. The workspace is the
 * credential's, never the body's.
 *
 * ANSWERED WHOLE, NOT STREAMED. A REST caller wants one JSON document; the
 * chat's SSE frames are collected and the final payload returned, exactly as
 * `cvl_ask` does. The engine is loaded lazily for the same reason that tool
 * loads it lazily: a static import would pull the turn engine into this
 * route's graph at load, and the archived transport shares that graph.
 */

const MAX_QUESTION = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function badRequest(error: string, code: string): Response {
  return Response.json({ error, code }, { status: 400 });
}

async function engine() {
  const [{ executeTurn }, { resolveEnv }] = await Promise.all([
    import('../../../../../apps/connect-server/lib/ask-turn.ts'),
    import('../../../../../apps/connect-server/lib/config.ts'),
  ]);
  return { executeTurn, resolveEnv };
}

export async function POST(req: Request): Promise<Response> {
  // Ask switched off (packages/db/src/ask-switch.ts): refused before anything
  // is looked up — the switch is about the deployment, not the caller.
  if (!askEnabled(process.env)) return Response.json(ASK_OFF, { status: 503 });
  // `resolvePrincipal` accepts an owner session for a write scope, and a
  // cookie-reachable write needs the same-origin guard every other one carries.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const url = new URL(req.url);
  const auth = await resolvePrincipal(req, url, ['operator:run']);
  if (!auth.ok) return authErrorResponse(auth);

  let body: { question?: unknown; conversation_id?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return badRequest('body must be JSON', 'bad_json');
  }
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (question === '' || question.length > MAX_QUESTION) {
    return badRequest('question must be a non-empty string of at most 2,000 characters.', 'bad_question');
  }
  const conversationId =
    typeof body.conversation_id === 'string' && UUID_RE.test(body.conversation_id) ? body.conversation_id : null;

  const { executeTurn, resolveEnv } = await engine();
  const frames: Array<{ event: string; data: unknown }> = [];
  const out = {
    frames,
    send(event: string, data: unknown): void {
      frames.push({ event, data });
    },
    close(): void {},
  };
  const db = (await getDb()).rawDriver() as unknown as PgDriver;
  const outcome = await executeTurn(
    { env: resolveEnv(), store: db, fetchImpl: fetch },
    { ws: auth.workspaceId, question, conversationId, surface: null },
    out,
  );
  if (outcome.kind === 'no_such_thread') {
    return Response.json({ error: 'conversation_id names no thread in this workspace.', code: 'no_such_thread' }, { status: 404 });
  }
  // The prose is model-written over measured citations; said as such.
  return Response.json({ evidence: 'modelled', ...outcome.payload });
}
