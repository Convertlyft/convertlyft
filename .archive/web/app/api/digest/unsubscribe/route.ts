import { getDb, recordUnsubscribeRefusal, setDigestEmailSubscription } from '@convertlyft/db';
import { verifyUnsubscribeToken } from '../../../../lib/unsubscribe-token';

/**
 * Unsubscribe from the digest email (CVL-76 / T1).
 *
 * NO COOKIE, BY NECESSITY. An email client cannot send one, so the link
 * carries a signed token naming exactly one member of exactly one workspace
 * (lib/unsubscribe-token). That is also why there is no same-origin guard
 * here: `assertSameOrigin` protects cookie-authenticated writes, and this
 * route deliberately authenticates on the token alone. It reads no workspace
 * data and grants no session, so the token can buy nothing else.
 *
 * A GET NEVER WRITES. Corporate link scanners and inbox prefetchers fetch
 * every URL in a message, and a GET that unsubscribed on sight would silently
 * stop the mail of members who never clicked, with no signal anywhere. So GET
 * verifies the token and renders a confirmation page whose form POSTs the same
 * token back; POST is the only path that writes. RFC 8058 one-click already
 * arrives as a POST (with the List-Unsubscribe-Post header), so nothing is
 * lost: that request carries the bare link and gets JSON, while the page's own
 * form adds `confirm=1` and gets a page. Both are idempotent — clicking twice
 * leaves the member unsubscribed, never subscribed again.
 *
 * A bad or tampered token is 400 and writes nothing.
 *
 * EVERY CONTROL NAMED BELOW EXISTS. This page used to tell the reader to reply
 * to a briefing: there is no reply_to on the send, the From is a Resend
 * sending identity, and nothing in this repo reads inbound mail — so the
 * instruction pointed at an inbox nobody opens. The switch it names now is the
 * one `/api/digest/email-prefs` backs and the Overview's digest panel renders.
 */

const CONFIRM_TITLE = 'Stop these briefings?';
const CONFIRM_BODY =
  'This stops the Convertlyft briefings for this workspace, for you only. Your dashboard is unchanged.';
const CONFIRM_LABEL = 'Stop sending me these emails';
const OK_TITLE = 'You are unsubscribed';
const OK_BODY =
  'We will stop sending you these briefings for this workspace. Your dashboard is unchanged. You can turn them back on from the digest panel in your dashboard.';
const BAD_TITLE = 'That link did not work';
const BAD_BODY =
  'We could not read that unsubscribe link — it may have been broken by your email program. Open your dashboard and switch the emails off in the digest panel.';

function page(title: string, body: string, status: number, extra = ''): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${title} · Convertlyft</title></head>` +
      `<body style="font-family:Dubai,system-ui,-apple-system,Segoe UI,sans-serif;color:#e8edf2;background:#0d1520;margin:0;padding:48px 20px">` +
      `<main style="max-width:520px;margin:0 auto;background:#16202c;border:1px solid #2a3644;border-radius:12px;padding:26px">` +
      `<h1 style="font-size:19px;margin:0 0 10px">${title}</h1>` +
      `<p style="font-size:14.5px;line-height:1.6;color:#97a3b0;margin:0">${body}</p>` +
      `${extra}</main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

/** The one control on the confirmation page: the same link, by POST. */
function confirmForm(action: string): string {
  return (
    `<form method="post" action="${action}" style="margin:18px 0 0">` +
    // Ink ON the brand green is #06231a, never white — white fails contrast
    // on #35b287 (docs/BRAND.md §Color).
    `<button type="submit" style="font:inherit;font-size:14px;font-weight:500;color:#06231a;` +
    `background:#35b287;border:0;border-radius:8px;padding:10px 16px;cursor:pointer">` +
    `${CONFIRM_LABEL}</button></form>`
  );
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
}

/**
 * CVL-303 — a refused link stops being silent.
 *
 * The cron host signs these links and the web app verifies them, so
 * `CONVERTLYFT_SESSION_SECRET` must be the same value on both or EVERY link
 * mailed out is dead on arrival (`lib/unsubscribe-token`). Until this line, a
 * recipient who clicked a dead one got a 400 page and nothing was recorded
 * anywhere — no row, no counter, no log — while the run that mailed it
 * reported `sent: 5, failed: 0`, which is true and says nothing about the link
 * inside. A link that CANNOT work and a link nobody clicked were the same
 * observation, and they need different people.
 *
 * THE TWO REASONS ARE THE POINT, not decoration. `no_token` is a mangled URL —
 * a mail client that broke the query string, or a scanner fetching the path
 * bare. `invalid` is a well-formed token whose signature did not verify, which
 * on this path is what a secret mismatch between the two hosts looks like. One
 * counter for both would answer neither question.
 *
 * THE TOKEN ITSELF IS NEVER LOGGED. It is a bearer credential naming a member
 * of a workspace, and a log line is a place secrets go to be read later. The
 * reason and the method are the whole signal; whoever needs more has the
 * timestamp.
 */
async function refusedUnsubscribe(
  reason: 'no_token' | 'invalid',
  method: 'GET' | 'POST',
): Promise<void> {
  console.warn(`[cvl-unsubscribe] unsubscribe_token_invalid reason=${reason} method=${method}`);
  // ROUND 2. The line above is what a human tailing a deploy reads. It is not
  // what a query can find: this project carries `[]` Vercel log drains and its
  // runtime-logs API answers 404 (measured 2026-08-19), so it reaches an
  // ephemeral dashboard view and nothing else. The counter is the durable
  // half — one row per (day, reason, method), incremented, because this route
  // is unauthenticated and a row per request would be an unbounded write
  // anyone holding the link could drive.
  try {
    await recordUnsubscribeRefusal(
      (await getDb()).rawDriver(),
      reason,
      method,
      new Date().toISOString(),
    );
  } catch (err) {
    // THE REFUSAL MUST NOT DEPEND ON THE COUNTER. A 400 that became a 500
    // because this table was unreachable would turn a dead link into a broken
    // site, and the recipient is already having the worse day. Losing the
    // count is the cheaper failure, and it says so rather than passing.
    console.warn(`[cvl-unsubscribe] refusal_counter_write_failed reason=${reason} method=${method}`);
    console.warn(`[cvl-unsubscribe] refusal_counter_error ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function unsubscribe(req: Request): Promise<{ ok: boolean }> {
  const token = new URL(req.url).searchParams.get('token');
  const claim = verifyUnsubscribeToken(token);
  if (!claim) {
    await refusedUnsubscribe(token ? 'invalid' : 'no_token', 'POST');
    return { ok: false };
  }
  const db = (await getDb()).rawDriver();
  await setDigestEmailSubscription(
    db,
    claim.workspaceId,
    claim.userId,
    false,
    new Date().toISOString(),
  );
  return { ok: true };
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!verifyUnsubscribeToken(token)) {
    await refusedUnsubscribe(token ? 'invalid' : 'no_token', 'GET');
    return page(BAD_TITLE, BAD_BODY, 400);
  }
  const action = escapeAttribute(`${url.pathname}?token=${encodeURIComponent(token!)}&confirm=1`);
  return page(CONFIRM_TITLE, CONFIRM_BODY, 200, confirmForm(action));
}

export async function POST(req: Request): Promise<Response> {
  const { ok } = await unsubscribe(req);
  // The confirmation page's own form asks for a page back; the one-click mail
  // header asks for nothing and gets JSON.
  if (new URL(req.url).searchParams.get('confirm') === '1') {
    return ok ? page(OK_TITLE, OK_BODY, 200) : page(BAD_TITLE, BAD_BODY, 400);
  }
  return ok
    ? Response.json({ subscribed: false })
    : Response.json({ error: 'this unsubscribe link is not valid' }, { status: 400 });
}
