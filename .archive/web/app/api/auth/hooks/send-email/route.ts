import { getTransactionalEmailProvider } from '@convertlyft/db/transactional-email';
import { verifyHookSignature } from '../../../../../lib/gotrue-hook';
import { renderPasswordChangedMail } from '../../../../../lib/password-changed-mail';

/**
 * POST /api/auth/hooks/send-email — GoTrue's Send Email hook (CVL-865). CALLED FROM OUTSIDE THIS REPOSITORY, by
 * GoTrue's own servers, like before-user-created.
 *
 * Captcha is off, so anyone holding the public key can make GoTrue mail a known address (/magiclink, /otp, /recover):
 * a mail bomb, an account oracle, a pending recovery_token overwritten. We use no GoTrue mail but one: resets are
 * generate_link plus our own sender (CVL-704), signups are invite-only. So every type is refused, and on a refusal
 * GoTrue writes nothing: sendMagicLink calls sendEmail at mail.go:498 and writes recovery_token / recovery_sent_at only
 * after, at :511-512 (supabase/auth v2.197.0).
 *
 * Except `recovery` (the public /recover), which is accepted and dropped (Orch ruling 10 Nov): /recover answers an
 * unknown address 200 before any mail (recover.go:54-55), so a refusal for a known one would be a new oracle. Its
 * cost, as before this hook: GoTrue then writes a new recovery_token (mail.go:426-428), so a stranger's /recover still
 * spends a pending reset link, now with no mail to anyone.
 *
 * The one exception is password_changed_notification, which production has on with our template: an enabled hook
 * replaces SMTP (mail.go:816 returns at :879, before the mailer at :886), so the hook sends it itself, to the user's
 * own address, in production's words byte for byte.
 */
export async function POST(req: Request): Promise<Response> {
  // No same-origin guard: the caller is GoTrue's server. The signature over the exact bytes is the authentication.
  const secret = process.env.GOTRUE_HOOK_SECRET;
  if (!secret) {
    console.error('send-email hook refused: GOTRUE_HOOK_SECRET is not set');
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const body = await req.text();
  if (!verifyHookSignature(secret, req.headers, body, Math.floor(Date.now() / 1000))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let payload: { user?: { email?: unknown }; email_data?: { email_action_type?: unknown } } | null = null;
  try {
    payload = JSON.parse(body);
  } catch {
    // Unparseable from a caller holding the secret: refused, below.
  }
  const email = payload?.user?.email;
  if (payload?.email_data?.email_action_type === 'password_changed_notification' && typeof email === 'string' && email) {
    const mail = renderPasswordChangedMail(email, body);
    const sent = await getTransactionalEmailProvider().send({ to: email, ...mail });
    if (sent.ok) return Response.json({});
    // GoTrue only logs a failed notification (user.go:231-234): the password change stands either way.
    console.error(`send-email hook: password changed mail not sent: ${sent.error}`);
    return Response.json({ error: { http_code: 500, message: 'password changed mail not sent' } });
  }
  if (payload?.email_data?.email_action_type === 'recovery') return Response.json({});
  // beforeUserCreatedVerdict's refusal, word for word: /magiclink for an unknown address is refused by that hook (it
  // would create the user), so a known address refused here answers the same.
  return Response.json({ error: { http_code: 403, message: 'signups are invite-only' } });
}
