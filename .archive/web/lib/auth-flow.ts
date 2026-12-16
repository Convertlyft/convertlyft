/**
 * CVL-66 / S2 — the auth pages' flow logic, kept out of the components so it
 * can be asserted at the seam (tests/37) instead of through a DOM. Each
 * function performs the page's whole job: call the route, read the failure
 * the route reported, and say where the browser goes next.
 */

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export type FlowResult = { ok: true; next?: string } | { ok: false; error: string };

const GENERIC_ERROR = 'Something went wrong on our side — try again in a moment.';

/**
 * CVL-870: login/route.ts's refusal for a CONFIRMED account that is in no workspace (not OWNER_EMAIL, no membership,
 * no invite claimed). The one place its wording lives: the route sends it (code 'no_workspace'), the dashboard's gate
 * shows it as the server's sentence (capitalised, with a full stop), and VOICE below maps it for these pages.
 */
export const NO_WORKSPACE_REFUSAL = 'this account isn’t in a workspace yet. Ask the workspace owner to invite this address';
const PASSWORD_RULE = 'That password needs to be 10 to 72 characters — adjust it and try again.';

/**
 * Route strings → house voice (.claude/rules/voice.md). What the routes say
 * is a terse internal English — a contract with tests and API callers, not
 * with customers — so this stage owns every sentence a person actually reads.
 * Anything unrecognized gets the calm generic: a CSRF rejection, a JSON parse
 * complaint or a vendor sentence must never ride an error body onto a card.
 */
const VOICE: Record<string, string> = {
  'invalid email or password': "That email and password don't match — check them and try again.",
  'email and password are required': 'Enter your email and password, then try again.',
  'too many requests': 'That was a lot of tries — give it a minute and try again.',
  'a valid invite code is required':
    "That invite code doesn't look right — check it against your invite email.",
  'email: must be a valid email address':
    "That doesn't look like an email address — check it and try again.",
  'password: must be 10-72 characters': PASSWORD_RULE,
  'password must be 10-72 characters': PASSWORD_RULE,
  'an account with this email already exists': 'That email already has an account — sign in instead.',
  'this reset link is invalid or has expired':
    "This reset link isn't active anymore — send yourself a new one.",
  'could not finish creating the account':
    "We couldn't finish creating your account — try again in a few minutes.",
  'google sign-in is not configured':
    "Google sign-in isn't available right now — use your email and password instead.",
  'github sign-in is not configured':
    "GitHub sign-in isn't available right now — use your email and password instead.",
  // Kept: production still holds accounts created before open signup, and the
  // sentence is still reachable from a stale deployment.
  'no invite for this account':
    "That account doesn't have an invite yet — sign up with your invite link or code first.",
  // Open signup's refusal. Under §7.3 the overwhelmingly likely reason a valid
  // password does not earn a cookie is an address nobody has confirmed yet, and
  // an unmapped sentence would fall through to the generic — which tells a
  // person nothing they can act on.
  'confirm your email address to finish setting up this account':
    'Check your inbox — confirm your email address and this account is ready.',
  [NO_WORKSPACE_REFUSAL]: `${NO_WORKSPACE_REFUSAL[0]!.toUpperCase()}${NO_WORKSPACE_REFUSAL.slice(1)}.`,
};

interface ErrorBody {
  error?: unknown;
  errors?: Array<{ field?: unknown; message?: unknown }>;
}

/** The failure the route reported, translated to house voice; never a status
 *  code, never the route's own wording. */
async function readError(res: Response): Promise<string> {
  let body: ErrorBody | null = null;
  try {
    body = (await res.json()) as ErrorBody;
  } catch {
    return GENERIC_ERROR;
  }
  if (typeof body?.error === 'string' && body.error.length > 0) {
    return VOICE[body.error] ?? GENERIC_ERROR;
  }
  const first = body?.errors?.[0];
  if (first && typeof first.message === 'string') {
    const raw =
      typeof first.field === 'string' ? `${first.field}: ${first.message}` : first.message;
    return VOICE[raw] ?? GENERIC_ERROR;
  }
  return GENERIC_ERROR;
}

function postJson(fetcher: Fetcher, path: string, body: unknown): Promise<Response> {
  return fetcher(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * The token from an owner's invite LINK (`/signup?invite=...`), carried
 * through both doors. It is the invite's whole proof (CVL-25 / H2), so it
 * travels on the request body rather than staying in the URL the browser
 * keeps in its history and its Referer.
 */
/**
 * OPEN SIGNUP (DESIGN.md §7.3). Signup no longer signs anybody in, so this no
 * longer names a page to go to: the browser stays where it is and the form says
 * to go and read an email. `next` is deliberately absent rather than
 * `/onboarding` — the account has no cookie and no workspace at this point, so
 * sending it to the wizard would be sending it to a bounce.
 *
 * `inviteCode` and `inviteToken` are still accepted and still forwarded so a
 * page or a deep link that carries one is not a hard error; the route ignores
 * them. They go when the sign-up page is rebuilt in `apps/web-w7`.
 */
export async function submitSignup(
  input: {
    email: string;
    password: string;
    inviteCode?: string;
    inviteToken?: string;
    /** D21 — the browser's own IANA zone. Captured here because after signup
     *  the moment is gone; `Intl` is the only place it can be had for free. */
    timezone?: string;
  },
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  const res = await postJson(fetcher, '/api/auth/signup', {
    email: input.email,
    password: input.password,
    ...(input.timezone ? { timezone: input.timezone } : {}),
    ...(input.inviteCode ? { invite_code: input.inviteCode } : {}),
    ...(input.inviteToken ? { invite_token: input.inviteToken } : {}),
  });
  if (!res.ok) return { ok: false, error: await readError(res) };
  return { ok: true };
}

/**
 * What the browser should send as `timezone`. Its own resolved zone, or nothing
 * — never a guess. A browser that cannot answer leaves the workspace column
 * NULL, which honestly reads "never captured" rather than asserting a place.
 */
export function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export async function submitSignin(
  input: { email: string; password: string; inviteToken?: string },
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  const res = await postJson(fetcher, '/api/auth/login', {
    email: input.email,
    password: input.password,
    ...(input.inviteToken ? { invite_token: input.inviteToken } : {}),
  });
  if (!res.ok) return { ok: false, error: await readError(res) };

  // Where "your workspaces are where you left them" actually leads: an
  // account with none has never finished onboarding.
  const listed = await fetcher('/api/workspaces/list');
  if (!listed.ok) return { ok: true, next: '/app' };
  const workspaces = (await listed.json()) as unknown[];
  return { ok: true, next: Array.isArray(workspaces) && workspaces.length === 0 ? '/onboarding' : '/app' };
}

/**
 * The OAuth buttons (CVL-129 Google, CVL-130 GitHub). The route answers the
 * GoTrue authorize URL and sets the PKCE state cookie; the caller navigates
 * to `next`. Both invite doors ride the body so a code someone typed — or the
 * invite link's token — survives the round-trip through the consent screen.
 */
async function startOAuthSignIn(
  path: string,
  input: { inviteCode?: string; inviteToken?: string },
  fetcher: Fetcher,
): Promise<FlowResult> {
  const res = await postJson(fetcher, path, {
    ...(input.inviteCode ? { invite_code: input.inviteCode } : {}),
    ...(input.inviteToken ? { invite_token: input.inviteToken } : {}),
  });
  if (!res.ok) return { ok: false, error: await readError(res) };
  const body = (await res.json()) as { url?: unknown };
  if (typeof body.url !== 'string' || body.url.length === 0) {
    return { ok: false, error: GENERIC_ERROR };
  }
  return { ok: true, next: body.url };
}

export function startGoogleSignIn(
  input: { inviteCode?: string; inviteToken?: string },
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  return startOAuthSignIn('/api/auth/google/start', input, fetcher);
}

export function startGithubSignIn(
  input: { inviteCode?: string; inviteToken?: string },
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  return startOAuthSignIn('/api/auth/github/start', input, fetcher);
}

/**
 * What /signin says when an OAuth callback bounced back with `?google=` /
 * `?github=`. Anything unrecognized gets the calm retry sentence — the param
 * is ours, but a URL is user-editable.
 */
function oauthReturnMessage(providerName: 'Google' | 'GitHub', param: string | null): string | null {
  if (param === null) return null;
  if (param === 'uninvited') {
    return `That ${providerName} account doesn't have an invite yet — sign up with your invite link or code first.`;
  }
  return `${providerName} sign-in didn't finish — try again in a moment.`;
}

export function googleReturnMessage(param: string | null): string | null {
  return oauthReturnMessage('Google', param);
}

export function githubReturnMessage(param: string | null): string | null {
  return oauthReturnMessage('GitHub', param);
}

export async function requestPasswordReset(
  email: string,
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  const res = await postJson(fetcher, '/api/auth/reset', { email });
  if (!res.ok) return { ok: false, error: await readError(res) };
  return { ok: true };
}

export async function completePasswordReset(
  input: { accessToken: string; password: string },
  fetcher: Fetcher = fetch,
): Promise<FlowResult> {
  const res = await postJson(fetcher, '/api/auth/reset/confirm', {
    access_token: input.accessToken,
    password: input.password,
  });
  if (!res.ok) return { ok: false, error: await readError(res) };
  // No session is minted from a recovery token — they sign in with the new
  // password, which also proves to them that it took.
  return { ok: true, next: '/signin' };
}
