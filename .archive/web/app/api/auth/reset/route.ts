import { EMAIL_ERROR, findAuthAccountByEmail, getDb, isEmail } from '@convertlyft/db';
import { resendSignupLink, sendRecoveryLink } from '../../../../lib/verification-mail';
import { afterResponse } from '../../../../lib/after-response';
import { clientIp, limitResponse, mailboxKey, sharedRateLimit, sharedWindowLimit } from '../../../../lib/rate-limit';
import { captchaRefusal, turnstileConfig, verifyTurnstile } from '../../../../lib/turnstile';
import { assertSameOrigin } from '../../../../lib/same-origin';

/** A reset request mails somebody — the ceiling is as much about not being an
 *  open relay for harassment as it is about us (CVL-25 / M3). */
const MAX_RESETS_PER_IP = 10;
const MAX_RESETS_PER_EMAIL = 3;
/** H8: per address per hour. Its project-wide hour (25, under Supabase's 30 emails an hour) went with the /recover
 *  fallback (CVL-865): a reset is generate_link plus our own sender, so it spends no Supabase email. */
const MAX_RESETS_PER_EMAIL_PER_HOUR = 5;

/**
 * CVL-704 (owner-run proof, 8 Nov 2026): one line per reset request saying how far it got, and one more when the settle
 * step ends, so a press can be traced in the function log (the request-log API misses requests). Fixed words and
 * booleans only: NEVER an address, a token or a link (.archive/web/tests/704-reset-trace.test.ts).
 * Reading them: `own_sender` says sent / no_link / send_failed; `unconfirmed` says
 * issued / limited. An `accepted` with no `settled` is settle lost or thrown: a throw also logs "after-response work
 * failed:".
 */
const trace = (stage: string, extra: Record<string, string | boolean> = {}): void =>
  console.info(JSON.stringify({ metric: 'auth.reset', stage, ...extra }));

/**
 * POST /api/auth/reset — request a password-reset email (CVL-64 / S1).
 * Body: { email }. Mails a reset link made by GoTrue's admin generate_link with our own sender (CVL-704; the only
 * way since CVL-865's send-email hook refuses GoTrue's /recover), except for an address whose sign-up link was never
 * opened, which gets that link again (CVL-570, settleReset). Always 200 for well-formed emails — whether the
 * account exists is never revealed.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) {
    trace('cross_origin');
    return csrf;
  }

  let body: { email?: unknown; captcha_token?: unknown };
  try {
    body = (await req.json()) as typeof body;
    // CVL-612 P-05: JSON that is not an object (`null`, a number) is no body either: a 400, never a 500.
    if (!body || typeof body !== 'object') throw new TypeError('not an object');
  } catch {
    trace('bad_body');
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  // The one shared email validator (CVL-25 / M4): the old regexp's `[^\s@]`
  // admitted every C0 control character, NUL included.
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!isEmail(email)) {
    trace('bad_email');
    return Response.json(
      { errors: [{ field: 'email', message: EMAIL_ERROR }] },
      { status: 400 },
    );
  }

  const ip = clientIp(req);
  // H10: once Turnstile keys are set, a reset request carries a token Cloudflare accepts.
  const turnstile = turnstileConfig();
  if (turnstile && !(await verifyTurnstile(turnstile, typeof body.captcha_token === 'string' ? body.captcha_token : '', ip))) {
    trace('captcha_refused');
    return captchaRefusal(turnstile);
  }
  for (const [key, ceiling, label] of [
    [`reset:ip:${ip}`, MAX_RESETS_PER_IP, 'ip'],
    [`reset:email:${mailboxKey(email)}`, MAX_RESETS_PER_EMAIL, 'mailbox'],
  ] as const) {
    const limit = await sharedRateLimit(key, ceiling);
    if (!limit.ok) {
      trace('limited', { limit: label });
      return limitResponse(limit);
    }
  }
  // CVL-704: our own sender spends no project-wide Supabase hour, so there is none to keep, and none for strangers to
  // drain (P-07). CVL-865: it is the only sender, so the hour went with the /recover fallback.
  const hour = await sharedWindowLimit(`reset:email-hour:${mailboxKey(email)}`, MAX_RESETS_PER_EMAIL_PER_HOUR, 60 * 60);
  if (!hour.ok) {
    trace('limited', { limit: 'mailbox_hour' });
    return limitResponse(hour);
  }

  // CVL-570: an address whose sign-up link was never opened has no password and no workspace yet. A provider reset
  // would confirm the address and still leave it with nowhere to land, so it gets its sign-up link again instead (the
  // link sets the password AND provisions). The answer is the same 200 either way: nothing says which was sent.
  // Review of #1758: everything whose cost depends on the address runs after the answer (as signup's H13), so a known,
  // unconfirmed or unknown address answer in the same time, with the same body.
  trace('accepted');
  await afterResponse(() => settleReset(email));
  return Response.json({ ok: true }, { status: 200 });
}

/** The address-dependent half of a reset. Never throws to the caller. */
async function settleReset(email: string): Promise<void> {
  const driver = (await getDb()).rawDriver();
  const existing = await findAuthAccountByEmail(driver, email);
  if (existing && !existing.emailConfirmedAt) {
    trace('settled', { branch: 'unconfirmed', outcome: await resendSignupLink(driver, existing.id, email) });
    return;
  }
  // CVL-612 (review of #1881): an address with no account gets nothing from Supabase (/recover answers 200 and sends
  // nothing), so it is never asked: its calls would spend the per-IP /recover allowance the real resets share. The
  // answer has gone already, the same 200 either way.
  if (!existing) {
    trace('settled', { branch: 'unknown' });
    return;
  }
  trace('settled', { branch: 'own_sender', outcome: await sendRecoveryLink(email) });
}
