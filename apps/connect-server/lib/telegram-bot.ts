/**
 * TELEGRAM — THE FOURTH DOOR TO THE AGENT. Chat UI, REST API, MCP, and now a
 * bot: all four run the same turn engine (`executeTurn`), so a question asked
 * in Telegram gets exactly the answer the dashboard chat would give —
 * citations resolved, refusals included, spend against the same daily ceiling.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * loop's lesson). The signed-in dashboard mints a one-time code; the person
 * clicks t.me/<bot>?start=<code>; consuming the code — an atomic UPDATE that
 * refuses reuse and expiry — binds their chat_id to the workspace. One chat,
 * one workspace, chat_id primary key. The link records whose seat minted the
 * code (0338), every turn re-checks that seat, and removing it cuts the chat.
 *
 * THE WEBHOOK REPLIES, THEN ACKS. It used to answer 200 first and run the
 * turn detached, but on Vercel the function freezes after the response, so the
 * reply never went out (2026-10-11). Telegram retries a slow answer, and a
 * replayed update must not bill a second turn — so the handler dedupes on
 * update_id before the turn runs, typing indicator on.
 *
 * Credentials, by NAME: CVL_TELEGRAM_BOT_TOKEN (BotFather), the bot's
 * CVL_TELEGRAM_BOT_USERNAME, and CVL_TELEGRAM_WEBHOOK_SECRET (ours, checked
 * against Telegram's X-Telegram-Bot-Api-Secret-Token header). Any absent →
 * this whole door is dark, silently.
 */
import type http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { PgDriver } from './connections-store.ts';
import type { AskRouteDeps } from './ask-routes.ts';
import type { RequireRole } from './authz.ts';
import { executeTurn, type AskExecInput } from './ask-turn.ts';
import { ROOMS, WORK } from '../../../packages/db/src/owner-words.ts';
import { askEnabled } from '../../../packages/db/src/ask-switch.ts';
import { getMembership, refusal, type Membership } from '../../../packages/db/src/members.ts';

const CODE_TTL_MINUTES = 15;
const TG_MESSAGE_LIMIT = 4000; // hard API cap is 4096; headroom for joins

export interface TelegramDeps {
  env: AskRouteDeps['env'];
  store: PgDriver;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /**
   * 401 unauthenticated · 403 non-member · 403 member-when-owner-required.
   *
   * USED BY `handleTelegramLink` ONLY. `handleTelegramWebhook` must never call
   * it: api.telegram.org has no `__Host-cvl_account` cookie, and that route carries
   * its own credential (the `secret_token` header) precisely because it cannot
   * carry ours.
   */
  requireRole: RequireRole;
  /** The turn engine — injectable so tests prove the bridge without a model. */
  runTurn?: typeof runTurnForTelegram;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const api = (env: TelegramDeps['env'], method: string) =>
  `https://api.telegram.org/bot${env.CVL_TELEGRAM_BOT_TOKEN}/${method}`;

async function tg(deps: TelegramDeps, method: string, body: Record<string, unknown>): Promise<void> {
  try {
    const res = await deps.fetchImpl(api(deps.env, method), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`telegram-bot: ${method} answered ${res.status}`);
  } catch (cause) {
    console.error(`telegram-bot: ${method}: ${(cause as Error).message}`);
  }
}

/** An answer, split at the API's message cap on line boundaries where possible. */
function chunks(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > TG_MESSAGE_LIMIT) {
    let cut = rest.lastIndexOf('\n', TG_MESSAGE_LIMIT);
    if (cut < TG_MESSAGE_LIMIT / 2) cut = TG_MESSAGE_LIMIT;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.trim() !== '') out.push(rest);
  return out;
}

/**
 * A Telegram turn carries the seat it speaks as — the linker's, re-read for
 * this turn — as the same `Membership` the web door's role gate reads, so the
 * turn's tools can be scoped to its rights exactly as a browser turn's are.
 */
export type TelegramTurnInput = AskExecInput & { membership: Membership };

/** One turn through the shared engine, shaped for a chat message. */
export async function runTurnForTelegram(
  deps: TelegramDeps,
  input: TelegramTurnInput,
): Promise<string> {
  const frames: Array<{ event: string; data: unknown }> = [];
  const out = {
    frames,
    send(event: string, data: unknown) {
      frames.push({ event, data });
    },
    close() {},
  };
  const outcome = await executeTurn(
    { env: deps.env, store: deps.store, fetchImpl: deps.fetchImpl },
    input,
    out as never,
  );
  if (outcome.kind !== 'answered') return 'That conversation no longer exists here. Ask again and a fresh one starts.';
  const p = outcome.payload as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof p.refusal === 'string' && p.refusal !== '' && p.status === 'refused') {
    parts.push(p.refusal);
  } else if (typeof p.answer === 'string' && p.answer !== '') {
    parts.push(p.answer);
  } else {
    parts.push('Nothing could be answered for that — the dashboard chat has the full picture.');
  }
  const cannot = Array.isArray(p.cannot_measure) ? (p.cannot_measure as string[]) : [];
  if (cannot.length > 0) parts.push('', 'What cannot be measured here:', ...cannot.map((l) => `- ${l}`));
  const proposals = Array.isArray(p.proposals) ? (p.proposals as Array<Record<string, unknown>>) : [];
  for (const card of proposals) {
    parts.push('', `PROPOSED — ${String(card.title ?? card.action)}`, String(card.line ?? ''), 'Approve it from the dashboard chat.');
  }
  return parts.join('\n');
}

/* ------------------------------------------------------------------------ */
/* Link minting and status — the role-gated side                             */
/* ------------------------------------------------------------------------ */

export async function handleTelegramLink(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: TelegramDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/telegram/link') return false;
  const method = req.method ?? 'GET';
  const configured = Boolean(deps.env.CVL_TELEGRAM_BOT_TOKEN && deps.env.CVL_TELEGRAM_WEBHOOK_SECRET);
  const username = deps.env.CVL_TELEGRAM_BOT_USERNAME ?? null;

  if (method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A READ, so `member` — whether a chat is linked is workspace state anyone
    // in the workspace may see.
    const readAuthz = await deps.requireRole(req, ws, 'member');
    if (!readAuthz.ok) return json(res, readAuthz.status, { error: readAuthz.error }), true;
    const rows = await deps.store.query<{ chat_id: string; linked_at: string; linked_by: string | null }>(
      `select chat_id::text, linked_at, linked_by from telegram_links where workspace_id = $1`,
      [ws],
    );
    // A link from before 0338 names nobody: it still receives, but must be made again.
    const needsRelink = rows.some((r) => r.linked_by === null);
    return json(res, 200, { configured, username, linked: rows.length > 0, linked_at: rows[0]?.linked_at ?? null, needs_relink: needsRelink }), true;
  }

  if (method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    /**
     * OWNER, and before either action. A minted code BINDS A CHAT to this
     * workspace: whoever redeems it gets a Telegram conversation wired to the
     * same turn engine the dashboard uses, asks that workspace's agent
     * anything, and bills every answer to that workspace — while never
     * appearing in `workspace_members` at all. That is a durable back door, not
     * a row, and it is not a read-only person's to hand out. `disconnect` is
     * the same authority in reverse: it cuts a link the owner set up.
     *
     * SEC-12: the right is `ai_spend`, not `destinations` — every message in a
     * linked chat runs a turn that spends this workspace's AI budget.
     */
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
    if (body?.action === 'disconnect') {
      await deps.store.exec(`delete from telegram_links where workspace_id = $1`, [ws]);
      return json(res, 200, { status: 'disconnected' }), true;
    }
    if (!configured) {
      return json(res, 503, { error: 'not_configured', reason: 'The Telegram bot is not set up on this deployment yet.' }), true;
    }
    // Base64url is Telegram-deep-link safe ([A-Za-z0-9_-], <=64 chars).
    const code = randomBytes(24).toString('base64url');
    await deps.store.exec(
      `insert into telegram_link_codes (code, workspace_id, minted_by, expires_at)
       values ($1, $2, $3, now() + interval '${CODE_TTL_MINUTES} minutes')`,
      // Who minted it: the chat it binds speaks as this seat (0338).
      [code, ws, authz.account.userId],
    );
    return json(res, 200, {
      code,
      expires_in_minutes: CODE_TTL_MINUTES,
      url: username ? `https://t.me/${username}?start=${code}` : null,
    }), true;
  }

  return json(res, 405, { error: 'method_not_allowed' }), true;
}

/* ------------------------------------------------------------------------ */
/* The webhook — Telegram's side, above the owner gate                       */
/* ------------------------------------------------------------------------ */

interface TgUpdate {
  update_id?: number;
  message?: {
    text?: string;
    chat?: { id?: number };
  };
}

const RELINK = 'Connect it again from Settings → Telegram in your dashboard.';

/**
 * THE SEAT BEHIND THE CHAT, RE-READ ON EVERY TURN. A linked chat spends this
 * workspace's AI budget as the person who linked it, so each turn asks what
 * POST /connect/ask/turn asks of a browser (authz.ts): a live seat holding
 * `ai_spend`, on an account that is not suspended. Soft suspension reads only
 * and a turn spends, so both kinds refuse. A link from before 0338 names
 * nobody, and nobody can be checked, so it runs nothing until it is re-linked.
 */
async function linkerSeat(
  deps: TelegramDeps,
  ws: string,
  linkedBy: string | null,
): Promise<{ membership: Membership } | { refused: string }> {
  if (!linkedBy) {
    return { refused: `This chat was connected before Convertlyft recorded who connected it, so it cannot ask questions. ${RELINK}` };
  }
  const membership = await getMembership(deps.store, ws, linkedBy);
  if (!membership || refusal(membership, 'ai_spend')) {
    return { refused: `The person who connected this chat can no longer ask questions in this workspace. ${RELINK}` };
  }
  const [row] = await deps.store.query<{ kind: string | null }>('SELECT cvl_account_suspension($1) AS kind', [ws]);
  if (row?.kind === 'lock') return { refused: 'This account is locked, so nothing can be asked here.' };
  if (row?.kind === 'soft') return { refused: 'This account is suspended, so questions cannot be asked here for now.' };
  return { membership };
}

async function processUpdate(deps: TelegramDeps, update: TgUpdate): Promise<void> {
  const chatId = update.message?.chat?.id;
  const text = (update.message?.text ?? '').trim();
  const updateId = update.update_id ?? 0;
  if (typeof chatId !== 'number' || text === '') return;

  const linked = await deps.store.query<{ workspace_id: string; last_update_id: string | null; linked_by: string | null }>(
    `select workspace_id, last_update_id::text, linked_by::text from telegram_links where chat_id = $1`,
    [chatId],
  );

  // THE START CODE — the click that binds. Consumed atomically: a used or
  // expired code updates zero rows and links nothing.
  const start = text.match(/^\/start\s+([A-Za-z0-9_-]{10,64})$/);
  if (start) {
    const consumed = await deps.store.query<{ workspace_id: string; minted_by: string | null }>(
      `update telegram_link_codes set used_at = now()
        where code = $1 and used_at is null and now() < expires_at
        returning workspace_id, minted_by::text`,
      [start[1]],
    );
    const ws = consumed[0]?.workspace_id;
    if (!ws) {
      await tg(deps, 'sendMessage', { chat_id: chatId, text: 'That link has expired or was already used. Mint a fresh one from Settings → Telegram in your dashboard.' });
      return;
    }
    await deps.store.exec(
      `insert into telegram_links (chat_id, workspace_id, last_update_id, linked_by)
       values ($1, $2, $3, $4)
       on conflict (chat_id) do update set workspace_id = excluded.workspace_id, linked_by = excluded.linked_by, linked_at = now()`,
      [chatId, ws, updateId, consumed[0]!.minted_by],
    );
    await tg(deps, 'sendMessage', {
      chat_id: chatId,
      // With Ask switched off the link still binds — a Telegram destination
      // sends findings to this chat — but there is no agent to promise.
      text: askEnabled(deps.env)
        ? 'Connected. This chat now speaks to your Convertlyft agent — ask about your site the way you would in the dashboard. /disconnect unlinks it.'
        : `Connected. ${WORK.items.charAt(0).toUpperCase()}${WORK.items.slice(1)} you send to Telegram from ${ROOMS.destinations.menu} arrive here. /disconnect unlinks it.`,
    });
    return;
  }

  if (linked.length === 0) {
    await tg(deps, 'sendMessage', { chat_id: chatId, text: 'This chat is not connected to a Convertlyft workspace yet. Open Settings → Telegram in your dashboard and click the connect link.' });
    return;
  }
  const ws = linked[0]!.workspace_id;

  // DEDUPE. Telegram redelivers on anything but a fast 200; a replayed update
  // must not bill a second turn. One statement (CVL-400): two deliveries arriving
  // together both read the old id when the check and the write were apart.
  if (!(await claimUpdate(deps.store, chatId, updateId))) return;

  if (text === '/disconnect') {
    await deps.store.exec(`delete from telegram_links where chat_id = $1`, [chatId]);
    await tg(deps, 'sendMessage', { chat_id: chatId, text: 'Disconnected. Nothing asked here reaches your workspace any more.' });
    return;
  }
  if (text === '/start') {
    await tg(deps, 'sendMessage', { chat_id: chatId, text: askEnabled(deps.env) ? 'Already connected. Ask away.' : 'Already connected.' });
    return;
  }
  // ASK SWITCHED OFF (packages/db/src/ask-switch.ts): the turn is Ask, so none
  // runs. The update is already acknowledged and consumed above, so Telegram
  // does not re-send it and it is not answered twice.
  if (!askEnabled(deps.env)) {
    await tg(deps, 'sendMessage', { chat_id: chatId, text: 'Asking questions here is switched off for now.' });
    return;
  }

  const seat = await linkerSeat(deps, ws, linked[0]!.linked_by);
  if ('refused' in seat) {
    await tg(deps, 'sendMessage', { chat_id: chatId, text: seat.refused });
    return;
  }

  await tg(deps, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  const run = deps.runTurn ?? runTurnForTelegram;
  // WHO IS ASKING is the linker's seat, re-read this turn: each write meets the
  // same rule its route does (ask-tools.ts), never more than that seat holds.
  const answer = await run(deps, {
    ws,
    question: text.slice(0, 2000),
    conversationId: null,
    surface: null,
    membership: seat.membership,
    authority: { membership: seat.membership },
  });
  for (const part of chunks(answer)) {
    await tg(deps, 'sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
  }
}

export async function handleTelegramWebhook(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: TelegramDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/telegram/webhook' || (req.method ?? '') !== 'POST') return false;
  const secret = deps.env.CVL_TELEGRAM_WEBHOOK_SECRET;
  const presented = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''), 'utf8');
  const expected = Buffer.from(secret ?? '', 'utf8');
  if (!secret || presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    // Same posture as the GitHub webhook: an unauthenticated caller learns
    // nothing but the refusal.
    return json(res, 401, { error: 'unauthorized' }), true;
  }
  const update = ((await deps.readJson(req)) ?? {}) as TgUpdate;
  // REPLY, THEN ACK. This runs on Vercel, which freezes the function once the
  // response is sent, and this stack has no waitUntil: a detached reply never
  // ran on prod (2026-10-11, /start got silence). A slow turn may make
  // Telegram retry, and that is safe: linked chats dedupe on update_id before
  // the turn, and link codes are consumed atomically. Always 200, so a failed
  // turn is not redelivered forever.
  await processUpdate(deps, update).catch((cause) => {
    console.error(`telegram-bot: update failed: ${(cause as Error).message}`);
  });
  json(res, 200, { ok: true });
  return true;
}

/**
 * CVL-400 (CON-790): take this update for the chat, or answer false when it (or a later one)
 * was taken already. A check-and-set in one UPDATE, so concurrent deliveries cannot both pass.
 * Update id 0 (a sender with no id) is always taken, as before.
 */
export async function claimUpdate(store: Pick<TelegramDeps['store'], 'query'>, chatId: number, updateId: number): Promise<boolean> {
  const taken = await store.query<{ chat_id: string }>(
    `update telegram_links set last_update_id = $2
      where chat_id = $1 and ($2 = 0 or coalesce(last_update_id, 0) < $2)
      returning chat_id::text`,
    [chatId, updateId],
  );
  return taken.length > 0;
}
