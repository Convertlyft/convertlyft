/**
 * D5 / D9 / D10 — THE FEED SURFACE.
 *
 *   GET  /connect/ask/feed   the cards
 *   POST /connect/ask/feed   dismiss · draft · approve
 *
 * Split out of `ask-routes.ts` at the repo's 500-line ceiling, like the
 * memory, pins and projects surfaces before it.
 *
 * READING IT SPENDS NOTHING, and that is the promise the whole slice rests on:
 * the cards are two reads over rows this product already wrote, so nothing is
 * spent while the owner is away. `draft` is the one verb here that costs a
 * model call, and only when the owner presses it — exactly as that action
 * costs one everywhere else in the product.
 *
 * NOTHING APPLIES ON THE FIRST CLICK. Pressing an action opens the approval
 * card; a second, separate press is the approval. A draft that fails or is
 * refused applies nothing at all.
 *
 * EVERY CARD ID IS PARSED, NOT TRUSTED, and every lookup is workspace-scoped
 * in SQL — a card from another workspace is a 404, as if the row did not
 * exist, and never a write.
 */
import type http from 'node:http';
import { recordFeedApproval } from './ask-events.ts';
import { dismissTrip, insightKey, readFeed } from './ask-feed.ts';
import { markInsight } from '../../../packages/db/src/insight/mark.ts';
import { ownerTimeZone } from './ask-dates.ts';
import { executeTurn } from './ask-turn.ts';
import { ASK_OFF, askEnabled } from '../../../packages/db/src/ask-switch.ts';
import { sink } from './ask-stream.ts';
import type { AskRouteDeps } from './ask-routes.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleFeed(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  /**
   * THE FEED (D5). Two reads over rows this product already wrote, and NO
   * MODEL CALL — that is the load-bearing property, not an optimisation: the
   * promise is that nothing is spent while the owner is away.
   *
   * The owner's zone rides on the query string here rather than in a page
   * context, because a feed read is not a turn. Absent or invalid renders UTC
   * and says so, exactly as everywhere else (R1).
   */
    const body = method === 'POST' ? await deps.readJson(req) : null;
    // The feed's one Ask verb: `draft` runs the turn engine, so it goes when
    // Ask is switched off (packages/db/src/ask-switch.ts). Dismiss and approve
    // stay — they are Home's.
    if (body?.action === 'draft' && !askEnabled(deps.env)) {
      json(res, 503, ASK_OFF);
      return true;
    }
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    const zone = ownerTimeZone(url.searchParams.get('tz'));

    if (method === 'GET') {
      json(res, 200, await readFeed(deps.store, ws, zone));
      return true;
    }
    if (method !== 'POST') {
      json(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    /**
     * A CARD ID NAMES THE ROW IT WAS BUILT FROM, and it is parsed here rather
     * than trusted: `insight:<uuid>` or `trip:<uuid>` and nothing else. Every
     * lookup below is workspace-scoped in SQL, so a card from another
     * workspace is a 404 — as if the row did not exist — and never a write.
     */
    const card = typeof body?.card === 'string' ? body.card : '';
    const at = card.indexOf(':');
    const kind = at === -1 ? '' : card.slice(0, at);
    const id = at === -1 ? '' : card.slice(at + 1);
    if ((kind !== 'insight' && kind !== 'trip') || !UUID_RE.test(id)) {
      json(res, 400, { error: 'bad_card' });
      return true;
    }
    const action = typeof body?.action === 'string' ? body.action : '';

    if (action === 'dismiss') {
      // AN INSIGHT GOES THROUGH THE EXISTING MARK ROUTE'S OWN VERB, so the
      // decision counters stay right and undo is the same `open` it always
      // was. A trip has no such state, so 0159 gave it one.
      if (kind === 'insight') {
        const key = await insightKey(deps.store, ws, id);
        if (key === null) {
          json(res, 404, { error: 'not_found' });
          return true;
        }
        await markInsight(deps.store as never, ws, key, 'ignored');
        json(res, 200, { dismissed: card });
        return true;
      }
      if (!(await dismissTrip(deps.store, ws, id))) {
        json(res, 404, { error: 'not_found' });
        return true;
      }
      json(res, 200, { dismissed: card });
      return true;
    }

    /**
     * DRAFT THE CHANGE (D9, D10). The card asked for a text change to the page
     * its finding is about, and this runs the SAME turn engine the chat runs,
     * with the same gates, the same citation rules and the same refusals.
     *
     * IT SPENDS, and the PRD says so: a model-drafted action costs a model
     * call when it is PRESSED, exactly as that action costs one everywhere
     * else in the product. Nothing was spent building the feed.
     *
     * NOTHING IS APPLIED HERE. The agent's `cvl_draft_swap` saves a swap
     * switched OFF and says so; a draft that fails or is refused applies
     * nothing at all, and the card offers Cancel.
     */
    if (action === 'draft') {
      const subject = typeof body?.subject === 'string' ? body.subject.slice(0, 300) : '';
      if (kind !== 'insight' || subject === '') {
        json(res, 400, { error: 'bad_draft' });
        return true;
      }
      if ((await insightKey(deps.store, ws, id)) === null) {
        json(res, 404, { error: 'not_found' });
        return true;
      }
      const out = sink(res, false);
      const outcome = await executeTurn(
        { env: deps.env, store: deps.store, fetchImpl: deps.fetchImpl },
        {
          ws,
          question:
            `Read the elements on ${subject} and draft ONE text change that addresses this: ` +
            `${typeof body?.title === 'string' ? body.title.slice(0, 200) : 'the finding on that page'}. ` +
            'Use a selector the page reading actually gives you. Do not touch a price, a stock level, ' +
            'legal wording or a claim about the business.',
          conversationId: null,
          surface: null,
          entry: 'feed',
          // The draft is a swap: the seat's own `experiments` right decides it (ask-tools.ts).
          authority: { membership: authz.membership },
        },
        out,
      );
      if (outcome.kind !== 'answered') {
        json(res, 200, { drafted: false, reason: 'the draft could not be started' });
        return true;
      }
      const payload = outcome.payload as { status?: string; answer?: string; refusal?: string | null; applied?: unknown[] };
      const applied = Array.isArray(payload.applied) ? payload.applied : [];
      // A REFUSED OR FAILED DRAFT APPLIES NOTHING, and says which it was in the
      // words the turn itself used rather than a sentence invented here.
      if (payload.status !== 'ready' && payload.status !== 'truncated') {
        json(res, 200, { drafted: false, reason: payload.refusal ?? 'the draft was not written' });
        return true;
      }
      json(res, 200, { drafted: applied.length > 0, applied, answer: payload.answer ?? '', reason: applied.length > 0 ? null : 'nothing on that page could be changed safely' });
      return true;
    }

    if (action === 'approve') {
      // WRITTEN ONLY AFTER THE ACTION SUCCEEDED (D10). The browser tells us
      // what it applied; a failed Approve never reaches here, and the card
      // stays on screen saying why. The card is re-checked against THIS
      // workspace first, so an approval can never name a row we cannot see.
      const applied = typeof body?.applied === 'string' ? body.applied.slice(0, 120) : '';
      if (applied === '') {
        json(res, 400, { error: 'bad_action' });
        return true;
      }
      const key = kind === 'insight' ? await insightKey(deps.store, ws, id) : null;
      if (kind === 'insight' && key === null) {
        json(res, 404, { error: 'not_found' });
        return true;
      }
      if (kind === 'trip') {
        const rows = await deps.store.query<{ id: string }>(
          `select id from watch_trips where id = $1 and workspace_id = $2`,
          [id, ws],
        );
        if (rows.length === 0) {
          json(res, 404, { error: 'not_found' });
          return true;
        }
      }
      await recordFeedApproval(deps.store, ws, card, applied);
      // A successful Approve on an insight card also marks it `acted`, through
      // the same route the rest of the product marks findings with.
      if (key !== null) await markInsight(deps.store as never, ws, key, 'acted');
      json(res, 200, { approved: card, action: applied });
      return true;
    }

    json(res, 400, { error: 'unknown_action' });
    return true;
  }

