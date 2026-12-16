import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import pg from 'pg';
import { makePool } from '../_lib/db.mjs';

/**
 * Unsubscribe from the Convertlyft briefing — the port for THIS deploy target.
 *
 * The live route today is the one the earlier Next application serves, and it
 * works: `/api/digest/unsubscribe` answers a tokenless GET with 400 from a
 * function that matched its own path, and people have been unsubscribing
 * through it. This file is not a fix for anything broken. It exists so the
 * capability travels with this project rather than depending on that older
 * deployment staying up, because the day it is retired the link in every
 * briefing already sent has to keep working.
 *
 * BYTE-FAITHFUL TO THE TOKEN SCHEME ON PURPOSE. Same `cvl.unsub.v1|` domain
 * label, same `CONVERTLYFT_SESSION_SECRET`, same three-part value. Links already
 * sitting in people's inboxes were signed by that scheme and must keep
 * verifying; a port that quietly changed the message space would invalidate
 * every one of them. CVL-388 S22 adds a four-part link that names its kind of email
 * (its own `cvl.unsub.v2|` label); three-part links keep verifying and keep their meaning.
 *
 * A GET NEVER WRITES. Corporate link scanners and inbox prefetchers fetch every
 * URL in a message, and a GET that unsubscribed on sight would silently stop
 * the mail of members who never clicked. So GET verifies the token and renders
 * a confirmation page whose form POSTs the same token back; POST is the only
 * path that writes. RFC 8058 one-click already arrives as a POST, so nothing is
 * lost: that request carries the bare link and gets JSON, while the page's own
 * form adds `confirm=1` and gets a page. Both are idempotent — clicking twice
 * leaves the member unsubscribed, never subscribed again.
 *
 * NO COOKIE, BY NECESSITY, and therefore no same-origin guard: an email client
 * cannot send one, so the link carries a signed token naming exactly one member
 * of exactly one workspace. It reads no data, grants no session and cannot be
 * exchanged for one, so the token can buy nothing else.
 */

// --- the token (must stay byte-identical to packages/db/src/digest-unsubscribe.ts)

const GLOBAL_KEY = '__convertlyftUnsubscribeSecret__';

function secret() {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  // A random per-boot value verifies nothing the cron signed. That is the
  // correct failure: it makes the preflight's probe return 400, which stops the
  // batch, rather than mailing links this host will reject.
  if (!globalThis[GLOBAL_KEY]) globalThis[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return globalThis[GLOBAL_KEY];
}

/** The domain label separates this scheme's message space from the session
 *  cookie's, which is signed with the same secret. */
const UNSUBSCRIBE_DOMAIN = 'cvl.unsub.v1|';

function signature(workspaceId, userId) {
  return createHmac('sha256', secret())
    .update(`${UNSUBSCRIBE_DOMAIN}${workspaceId}.${userId}`)
    .digest('hex');
}

/** CVL-388 S22: the per-kind link (packages/db/src/digest-unsubscribe.ts categorySignature). */
const CATEGORY_DOMAIN = 'cvl.unsub.v2|';

function categorySignature(workspaceId, userId, category) {
  return createHmac('sha256', secret())
    .update(`${CATEGORY_DOMAIN}${workspaceId}.${userId}.${category}`)
    .digest('hex');
}

/** What each kind is called on the page (packages/db/src/email-prefs.ts EMAIL_KINDS phrase). */
export const KIND_PHRASE = {
  weekly_report: 'the Monday report',
  urgent_alerts: 'urgent alerts',
  ready_for_you: 'Ready for you emails',
  daily_brief: 'the daily email',
  getting_started: 'getting-started emails',
  site_reviews: 'site review emails', // CVL-519 S7c
};

function same(given, expected) {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** { workspaceId, userId, category } — category null for a link sent before S22 — or null. */
export function verifyUnsubscribeToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length === 3) {
    const [workspaceId, userId, given] = parts;
    if (!workspaceId || !userId || !same(given, signature(workspaceId, userId))) return null;
    return { workspaceId, userId, category: null };
  }
  if (parts.length === 4) {
    const [workspaceId, userId, category, given] = parts;
    if (!workspaceId || !userId || !Object.hasOwn(KIND_PHRASE, category)) return null;
    if (!same(given, categorySignature(workspaceId, userId, category))) return null;
    return { workspaceId, userId, category };
  }
  return null;
}

// --- the page ---------------------------------------------------------------

// An old link (no kind) always meant the daily email and the weekly one.
const OLD_LINK_PHRASE = 'the daily email and the Monday report';
const phraseOf = (claim) => (claim.category ? KIND_PHRASE[claim.category] : OLD_LINK_PHRASE);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const confirmTitle = (claim) => `Stop ${phraseOf(claim)}?`;
const confirmBody = (claim) =>
  `This stops ${phraseOf(claim)} for this site, for you only. Other Convertlyft emails and your dashboard are unchanged.`;
const CONFIRM_LABEL = 'Stop sending me these emails';
const OK_TITLE = 'You are unsubscribed';
const okBody = (claim) =>
  `${capital(phraseOf(claim))}: off for this site. You can turn it back on under Settings › Email updates in your dashboard.`;
const BAD_TITLE = 'That link did not work';
const BAD_BODY =
  'We could not read that unsubscribe link — it may have been broken by your email program. Open your dashboard and switch the emails off under Settings › Email updates.';

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
}

function page(res, title, body, status, extra = '') {
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${escapeHtml(title)} · Convertlyft</title></head>` +
      `<body style="font-family:Dubai,system-ui,-apple-system,Segoe UI,sans-serif;color:#e8edf2;background:#0d1520;margin:0;padding:48px 20px">` +
      `<main style="max-width:520px;margin:0 auto;background:#16202c;border:1px solid #2a3644;border-radius:12px;padding:26px">` +
      `<h1 style="font-size:19px;margin:0 0 10px">${escapeHtml(title)}</h1>` +
      `<p style="font-size:14.5px;line-height:1.6;color:#97a3b0;margin:0">${escapeHtml(body)}</p>` +
      `${extra}</main></body></html>`,
  );
}

/** The one control on the confirmation page: the same link, by POST. Ink ON the
 *  brand green is #06231a, never white — white fails contrast on #35b287. */
function confirmForm(action) {
  return (
    `<form method="post" action="${escapeHtml(action)}" style="margin:18px 0 0">` +
    `<button type="submit" style="font:inherit;font-size:14px;font-weight:500;color:#06231a;` +
    `background:#35b287;border:0;border-radius:8px;padding:10px 16px;cursor:pointer">` +
    `${CONFIRM_LABEL}</button></form>`
  );
}

/**
 * A refused link stops being silent.
 *
 * The two reasons are the point, not decoration. `no_token` is a mangled URL — a
 * mail client that broke the query string, or a scanner fetching the path bare.
 * `invalid` is a well-formed token whose signature did not verify, which on this
 * path is what a secret mismatch between the cron host and this one looks like.
 * One counter for both would answer neither question.
 *
 * THE TOKEN ITSELF IS NEVER LOGGED. It is a bearer credential naming a member of
 * a workspace, and a log line is a place secrets go to be read later.
 */
function refused(reason, method) {
  console.warn(`[cvl-unsubscribe] unsubscribe_token_invalid reason=${reason} method=${method}`);
}

// --- the write --------------------------------------------------------------

let pool = null;

/**
 * Turn the named kind off (an old link: the daily email and the Monday report), then keep the
 * pre-S22 flag in step, as setEmailPrefs does: stamped when both of those are off, so a code
 * rollback keeps the choice. Upserts only, so clicking twice changes nothing more. `q(sql, params)`
 * is the pool's query; tests pass a pglite one.
 */
export async function applyUnsubscribe(q, claim) {
  const kinds = claim.category ? [claim.category] : ['weekly_report', 'daily_brief'];
  for (const category of kinds) {
    await q(
      `insert into email_prefs (workspace_id, user_id, category, enabled, source) values ($1, $2, $3, false, 'switch')
       on conflict (workspace_id, user_id, category) do update set enabled = false, updated_at = now(), source = 'switch'`,
      [claim.workspaceId, claim.userId, category],
    );
  }
  await q(
    `insert into digest_email_prefs (workspace_id, user_id, unsubscribed_at)
     select $1, $2, case when not coalesce(w.enabled, true) and not coalesce(d.enabled, false) then now() end
       from (select 1) one
       left join email_prefs w on w.workspace_id = $1 and w.user_id = $2 and w.category = 'weekly_report'
       left join email_prefs d on d.workspace_id = $1 and d.user_id = $2 and d.category = 'daily_brief'
     on conflict (workspace_id, user_id) do update
       set unsubscribed_at = case when excluded.unsubscribed_at is not null then coalesce(digest_email_prefs.unsubscribed_at, now()) end`,
    [claim.workspaceId, claim.userId],
  );
}

async function unsubscribe(claim) {
  if (!pool) pool = makePool(pg, process.env.CONVERTLYFT_DB_PASSWORD ?? '');
  await applyUnsubscribe((sql, params) => pool.query(sql, params), claim);
}

export default async function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const token = url.searchParams.get('token');
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'GET') {
    const shown = verifyUnsubscribeToken(token);
    if (!shown) {
      refused(token ? 'invalid' : 'no_token', 'GET');
      return page(res, BAD_TITLE, BAD_BODY, 400);
    }
    const action = `${url.pathname}?token=${encodeURIComponent(token)}&confirm=1`;
    return page(res, confirmTitle(shown), confirmBody(shown), 200, confirmForm(action));
  }

  if (method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, POST');
    return res.end();
  }

  const claim = verifyUnsubscribeToken(token);
  if (!claim) {
    refused(token ? 'invalid' : 'no_token', 'POST');
    if (url.searchParams.get('confirm') === '1') return page(res, BAD_TITLE, BAD_BODY, 400);
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'this unsubscribe link is not valid' }));
  }

  try {
    await unsubscribe(claim);
  } catch (cause) {
    console.error('[cvl-unsubscribe] write failed:', cause);
    // Never tell somebody they are unsubscribed when they are not.
    if (url.searchParams.get('confirm') === '1') {
      return page(
        res,
        'We could not switch these off',
        'Something went wrong on our side and your preference was not saved. Please try again, or switch the emails off under Settings › Email updates in your dashboard.',
        500,
      );
    }
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'we could not save that preference' }));
  }

  if (url.searchParams.get('confirm') === '1') return page(res, OK_TITLE, okBody(claim), 200);
  res.statusCode = 200;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  return res.end(JSON.stringify({ subscribed: false }));
}
