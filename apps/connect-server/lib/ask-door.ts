/**
 * THE HTTP DOOR FOR ONE TURN.
 *
 * `ask-turn.ts` is the engine and knows nothing about a response object; this
 * is the part that reads a request, checks who is asking, and decides what a
 * refusal looks like on each of the two doors — the stream and the plain JSON
 * body. It was split out when the engine reached the repo's 500-line ceiling,
 * along the seam that was already there: everything here is transport.
 */
import type http from 'node:http';
import { NO_SUCH_THREAD_LINE } from './ask-copy.ts';
import { resolvePageContext } from './ask-context.ts';
import { askEntryFrom } from './ask-events.ts';
import { sink } from './ask-stream.ts';
import { executeTurn } from './ask-turn.ts';
import type { AskRouteDeps } from './ask-routes.ts';

const MAX_QUESTION = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleTurn(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<void> {
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  /**
   * THE ROLE GATE, AND IT IS FIRST BECAUSE THIS ROUTE SPENDS MONEY.
   *
   * Everything below opens a thread, records a turn and makes two calls to a
   * routed model, billed against this workspace's own daily ceiling
   * (`docs/design/AUTHZ-INVENTORY.md` §1 lists this route as the one that
   * SPENDS, with no check at all). A refusal that arrived after `executeTurn`
   * would still have cost the workspace real money, so it arrives before the
   * question is even validated — no row, no fetch, nothing on the bill.
   *
   * `owner`, not `member`: `docs/DESIGN.md` §7.2 puts Ask and billing on the
   * owner side of the line, and that is also what production already does —
   * `staging/api/connect/[provider].mjs` injects the shared secret only for the
   * owner's own email. Reading it as `member` would WIDEN access as a side
   * effect of an authorization rollout.
   */
  const authz = await deps.requireRole(req, ws, 'ai_spend');
  if (!authz.ok) return json(res, authz.status, { error: authz.error });
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (question === '' || question.length > MAX_QUESTION) return json(res, 400, { error: 'bad_question' });
  const asked = typeof body?.conversationId === 'string' && UUID_RE.test(body.conversationId) ? body.conversationId : null;
  const surface = typeof body?.surface === 'string' ? body.surface : null;
  /**
   * WHERE THIS QUESTION STARTED (D13a). A label, not a figure — one of seven
   * words, checked here against the published list.
   *
   * CHECKED BEFORE THE THREAD IS OPENED AND BEFORE ANY MODEL CALL, like the
   * question itself: a refusal that arrived later would already have left a
   * turn row that the counting then has to explain, and would already have
   * spent the workspace's money on a request we were going to refuse.
   *
   * `mcp` IS THE SERVER'S WORD, and this is the browser's door. A browser that
   * claims it is refused, so the one label meaning "asked through the machine
   * door" cannot be claimed by the door that is not it — otherwise the share
   * of days touching Ask, which excludes `mcp`, is a number anyone can move.
   */
  const entry = body?.entry === undefined || body?.entry === null ? null : askEntryFrom(body.entry);
  if (body?.entry !== undefined && body?.entry !== null && (entry === null || entry === 'mcp')) {
    return json(res, 400, { error: 'bad_entry' });
  }
  // D15 — which project this was asked inside. Validated to a SHAPE here;
  // whether it is this workspace's is settled in SQL by `moveThread`.
  const projectId = typeof body?.projectId === 'string' && UUID_RE.test(body.projectId) ? body.projectId : null;
  const pageContext = resolvePageContext(body?.context);
  // AN ANSWER TO A QUESTION A PRIOR TURN ASKED (T5.2). Validated to a shape
  // here; whether that turn asked anything is settled in SQL by `answerAsked`.
  const raw = body?.answering as { turnId?: unknown; answer?: unknown } | undefined;
  const answering =
    raw && typeof raw.turnId === 'string' && UUID_RE.test(raw.turnId) && typeof raw.answer === 'string' && raw.answer.trim() !== ''
      ? { turnId: raw.turnId, answer: raw.answer.trim().slice(0, 500) }
      : null;

  const streaming = String(req.headers.accept ?? '').includes('text/event-stream');
  const out = sink(res, streaming);
  const outcome = await executeTurn(
    { env: deps.env, store: deps.store, fetchImpl: deps.fetchImpl },
    // The asker's own seat: the door checked ai_spend; each write checks its own right.
    { ws, question, conversationId: asked, surface, context: pageContext, answering, entry, projectId, authority: { membership: authz.membership } },
    out,
  );
  if (outcome.kind === 'no_such_thread') {
    // A STREAM CANNOT ANSWER 404 — IT HAS ALREADY ANSWERED 200. The opening
    // status line leaves before the thread is known to exist, which is the
    // whole point of it, so by the time the turn finds the id belongs to
    // nobody the headers are long gone. `json()` here would call `writeHead` a
    // second time and throw ERR_HTTP_HEADERS_SENT, and the person watching
    // would get a dead socket instead of a sentence. So the stream says what
    // happened, in the vocabulary every other refusal uses, and closes. The
    // JSON door has written nothing yet and still answers 404.
    if (streaming) {
      out.send('refused', { reason: NO_SUCH_THREAD_LINE });
      out.send('done', { status: 'refused', answer: '', citations: [], refusal: NO_SUCH_THREAD_LINE });
      out.close();
      return;
    }
    return json(res, 404, { error: 'no_such_thread' });
  }
  if (streaming) out.close();
  else json(res, 200, outcome.payload);
}
