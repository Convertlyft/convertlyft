/**
 * D6 / D7 — THE PINS SURFACE.
 *
 *   GET  /connect/ask/pins   the grid, from stored state alone
 *   POST /connect/ask/pins   create · open · refresh · unpin
 *
 * RENDERING NEVER RUNS ANYTHING. The grid is a read of stored rows: no turn is
 * saved, no model is called, nothing is spent. "Open" means the owner PRESSED
 * the pin, and it is the only verb here that can cost money.
 *
 * AND EVEN THEN, ONLY WHEN THERE IS SOMETHING NEW. Freshness is the
 * workspace's newest event against the pin's own last run, both read from
 * rows. With nothing new the stored answer comes back with "as of ‹time› ·
 * nothing new since" and NO turn is saved — which is the whole point: the
 * Emberline workspace has been silent for 27 days, and every press of every
 * pin there would otherwise have bought the same sentence again.
 *
 * ONE RE-RUN AT A TIME. The claim is taken in the UPDATE's own predicate
 * (`ask-pins.ts`), so a second press while one is in flight starts nothing and
 * is told the pin is running.
 */
import type http from 'node:http';
import { ownerDate, ownerTimeZone } from './ask-dates.ts';
import { ledger } from './ask-ledger.ts';
import {
  claimPin,
  createPin,
  deletePin,
  finishPinRun,
  listPins,
  pinFreshness,
  readPin,
  releasePin,
  type PinRow,
} from './ask-pins.ts';
import { readProject } from './ask-projects.ts';
import { readThread } from './ask-store.ts';
import { executeTurn } from './ask-turn.ts';
import { sink } from './ask-stream.ts';
import type { AskRouteDeps } from './ask-routes.ts';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  // CVL-446 #7b: a pinned card's stored turn carries no cost_usd under Pricing v2 (scrubCredits), as the thread read.
  res.end(JSON.stringify(scrubCredits(body)));
}

/**
 * THE RANGE IS RESOLVED AGAIN AT EVERY RE-RUN, from its KEY.
 *
 * A pin stores "7d", not 2026-09-17..2026-09-24. Storing the resolved window
 * would pin the answer to a period nobody asked about: "the last 7 days",
 * re-run next month, has to mean next month's seven days.
 */
export function resolveRangeKey(key: string | null, today: Date): { key: string; from: string; to: string } | null {
  if (!key) return null;
  const day = (offset: number) => new Date(today.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const spans: Record<string, [number, number]> = {
    today: [0, 0],
    yesterday: [1, 1],
    '7d': [6, 0],
    '14d': [13, 0],
    '30d': [29, 0],
    live: [0, 0],
  };
  const span = spans[key];
  // A `custom` range cannot be re-resolved — its dates were the point, and
  // this pin did not keep them. It runs with no window rather than an invented
  // one, and the readings fall back to their own defaults.
  return span ? { key, from: day(span[0]), to: day(span[1]) } : null;
}

/** What the grid shows for one pin, without running anything. */
function card(pin: PinRow, zone: string | null) {
  return {
    id: pin.id,
    prompt: pin.prompt,
    project_id: pin.project_id,
    conversation_id: pin.conversation_id,
    last_run_at: pin.last_run_at,
    /** "as of ‹time›", in the owner's words. Null when it has never run. */
    as_of: pin.last_run_at ? ownerDate(pin.last_run_at, zone) : null,
    running: pin.run_started_at !== null,
  };
}

export async function handlePins(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const body = method === 'POST' ? await deps.readJson(req) : null;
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
  const zone = ownerTimeZone(url.searchParams.get('tz') ?? (body?.timeZone as string | undefined));

  if (method === 'GET') {
    // A project's grid shows its own pins; All shows everything, because a
    // project groups rather than hides.
    const only = url.searchParams.get('project');
    const rows = await listPins(deps.store, ws);
    const shown = UUID_RE.test(only ?? '') ? rows.filter((p) => p.project_id === only) : rows;
    json(res, 200, { pins: shown.map((p) => card(p, zone)) });
    return true;
  }
  if (method !== 'POST') {
    json(res, 405, { error: 'method_not_allowed' });
    return true;
  }

  const action = typeof body?.action === 'string' ? body.action : '';

  if (action === 'create') {
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (prompt === '' || prompt.length > 2_000) {
      json(res, 400, { error: 'bad_prompt' });
      return true;
    }
    // D15 — a project id from another workspace is a 404 here, not a pin
    // quietly filed under nothing. Everything else on this surface answers a
    // foreign id that way, and a pin the owner thinks is in a project but is
    // not would re-run with the wrong instructions for as long as it existed.
    const project = typeof body?.projectId === 'string' && UUID_RE.test(body.projectId) ? body.projectId : null;
    if (project !== null && (await readProject(deps.store, ws, project)) === null) {
      json(res, 404, { error: 'not_found' });
      return true;
    }
    const pin = await createPin(deps.store, ws, {
      prompt,
      page: typeof body?.page === 'string' ? body.page : null,
      rangeKey: typeof body?.rangeKey === 'string' ? body.rangeKey : null,
      projectId: project,
    });
    json(res, 200, { pin: card(pin, zone) });
    return true;
  }

  const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : '';
  if (id === '') {
    json(res, 400, { error: 'bad_pin' });
    return true;
  }

  if (action === 'unpin') {
    if (!(await deletePin(deps.store, ws, id))) {
      json(res, 404, { error: 'not_found' });
      return true;
    }
    json(res, 200, { unpinned: id });
    return true;
  }

  if (action !== 'open' && action !== 'refresh') {
    json(res, 400, { error: 'unknown_action' });
    return true;
  }

  const pin = await readPin(deps.store, ws, id);
  if (!pin) {
    json(res, 404, { error: 'not_found' });
    return true;
  }

  /** The answer this pin already has, as the page should render it. */
  const stored = async (line: string) => {
    const turns = await readThread(deps.store, ws, pin.conversation_id);
    return { pin: card(pin, zone), line, turn: turns[turns.length - 1] ?? null, ran: false };
  };

  const fresh = await pinFreshness(deps.store, ws, id);
  // OPEN RE-RUNS ONLY ON NEW DATA; REFRESH IS THE OWNER SAYING "ANYWAY".
  if (action === 'open' && !fresh.hasNew) {
    json(res, 200, await stored(`as of ${card(pin, zone).as_of} · nothing new since`));
    return true;
  }

  // THE CEILING, BEFORE THE CLAIM AND BEFORE ANY FETCH. At the ceiling the
  // cached answer shows and says why — the limit is visible, not silent.
  const spend = await ledger(deps.store, ws);
  if (spend.spent >= spend.cap) {
    json(
      res,
      200,
      await stored(
        `as of ${card(pin, zone).as_of} · not refreshed: this site has reached its daily spending ceiling`,
      ),
    );
    return true;
  }

  if (!(await claimPin(deps.store, ws, id))) {
    json(res, 200, await stored('Refreshing…'));
    return true;
  }

  const range = resolveRangeKey(pin.range_key, new Date());
  const out = sink(res, false);
  try {
    const outcome = await executeTurn(
      { env: deps.env, store: deps.store, fetchImpl: deps.fetchImpl },
      {
        ws,
        question: pin.prompt,
        conversationId: pin.conversation_id,
        surface: null,
        entry: 'pin',
        context: pin.page ? { page: pin.page, entity: null, range, timeZone: zone } : null,
        authority: { membership: authz.membership },
      },
      out,
    );
    if (outcome.kind !== 'answered') {
      await releasePin(deps.store, ws, id);
      json(res, 200, await stored(`Couldn't refresh · as of ${card(pin, zone).as_of}`));
      return true;
    }
    const payload = outcome.payload as { status?: string; turn_id?: string };
    // A FAILED, REFUSED OR CUT-SHORT RE-RUN KEEPS THE LAST GOOD ANSWER. The
    // claim is released and nothing else moves, so the owner still has what
    // they had and the line says the refresh did not happen.
    if (payload.status !== 'ready' && payload.status !== 'truncated') {
      await releasePin(deps.store, ws, id);
      json(res, 200, await stored(`Couldn't refresh · as of ${card(pin, zone).as_of}`));
      return true;
    }
    await finishPinRun(deps.store, ws, id, payload.turn_id ?? null);
    const after = await readPin(deps.store, ws, id);
    json(res, 200, { pin: card(after ?? pin, zone), line: null, ran: true, answer: outcome.payload });
    return true;
  } catch (cause) {
    await releasePin(deps.store, ws, id);
    json(res, 200, await stored(`Couldn't refresh · as of ${card(pin, zone).as_of}`));
    void cause;
    return true;
  }
}
