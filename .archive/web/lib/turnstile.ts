/**
 * H10 (SPEED-SCALE-BUILD, owner 2026-10-13): Cloudflare Turnstile on sign-up and reset, and on login
 * once an address has failed 3 times. The app's own routes are the door: public GoTrue sign-up is
 * already refused by the before-user-created hook (gotrue-hook.ts), and Supabase's own CAPTCHA setting
 * would demand a token on EVERY password sign-in, server-side ones included, with no "after 3".
 *
 * Off until both keys are set, so a deploy without them changes nothing. Once on, it fails closed: a
 * missing token, a refused one and an unreachable Cloudflare are all refused.
 */
export interface TurnstileConfig {
  secret: string;
  siteKey: string;
}

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstileConfig(env: Record<string, string | undefined> = process.env): TurnstileConfig | null {
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  return secret && siteKey ? { secret, siteKey } : null;
}

export async function verifyTurnstile(cfg: TurnstileConfig, token: string, ip: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetcher(SITEVERIFY, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: cfg.secret, response: token, remoteip: ip }).toString(),
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await res.json()) as { success?: unknown };
    return body?.success === true;
  } catch {
    return false;
  }
}

/** What the form reads: the code to show the check, and the PUBLIC site key to render it with. */
export function captchaRefusal(cfg: TurnstileConfig): Response {
  return Response.json(
    { error: 'please confirm you are a person, then try again', code: 'captcha_required', site_key: cfg.siteKey },
    { status: 400 },
  );
}
