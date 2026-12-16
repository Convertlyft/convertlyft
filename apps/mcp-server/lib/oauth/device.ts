/**
 * THE DEVICE APPROVAL PAGE — RFC 8628's `verification_uri` (Agent Surface S16).
 *
 * `POST /api/tokens/device/code` (CVL-175) has always answered with
 * `verification_uri: https://convertlyft.example/app/device`, and nothing served
 * that address in the current app, so a device flow could never finish. This
 * is that page. vercel.json rewrites `/app/device` to the OAuth door, which
 * hands it here as `/oauth/device`.
 *
 * IT IS THE CONSENT SCREEN, FOR A DEVICE. Same look, same sentences, same
 * rules (consent.ts): the person sees which site, what the app can see, and
 * every write as an opt-in that is off unless ticked. What differs is only
 * what a device can prove about itself, which is nothing: its `client_id` is
 * freeform, so it is always shown as an unverified app, and the person is
 * asked to check that the code on the page matches the code on the device
 * (RFC 8628 §5.4, remote phishing).
 *
 * THE STATE MACHINE IS NOT HERE. `packages/db/src/device-codes.ts` owns it —
 * expiry, one-time use, `slow_down` on the token endpoint, the role clamp.
 * This file reads the pending row, renders, and on the press calls approve or
 * deny once.
 *
 * CSRF: the form carries a signed blob bound to the account that was shown the
 * page (consent.ts's argument, unchanged), and a POST whose `Origin` is present
 * and is not this origin is refused before anything is read.
 */
import { isWriteScope, type ApiScope } from '../../../../packages/db/src/api-tokens';
import {
  approveDeviceCode,
  denyDeviceCode,
  DEVICE_GRANTABLE_WRITES,
  findPendingDeviceCode,
  USER_CODE_ALPHABET,
} from '../../../../packages/db/src/device-codes';
import { signedInRecently } from '../../../../packages/db/src/account-session';
import { can, getMembership } from '../../../../packages/db/src/members';
import { consentWorkspaces, oauthNextCookie, signInAgain } from './authorize';
import {
  CONNECTED_APPS_PATH,
  CONSENT_TTL_MS,
  EYE,
  MARK,
  SCOPE_SENTENCE,
  esc,
  noticePage,
  openBlob,
  optIn,
  page,
  sealBlob,
  workspaceRows,
} from './consent';
import { OPT_IN_LABEL } from './request';
import {
  needsSecondFactor,
  NO_API_ACCESS_DETAIL,
  NO_API_ACCESS_TITLE,
  NO_FRAME,
  NO_STORE,
  SECOND_FACTOR_DETAIL,
  type OauthDeps,
} from './routes';

/** Where the door answers (`serveOauth` re-addresses `/api/oauth/device` here). */
export const DEVICE_PATH = '/oauth/device';
/** The address people are sent to — the `verification_uri`. */
export const DEVICE_PAGE_PATH = '/app/device';

interface DeviceBlob {
  userCode: string;
  userId: string;
  exp: number;
}

const EXTRA_STYLE = `
.usercode { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:1.5rem; font-weight:650;
  letter-spacing:.12em; white-space:nowrap; }
.codebox { text-align:center; padding:.9rem 1rem; }
.codebox p { margin:0 0 .35rem; }
.field input.code-input { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:1.3rem;
  letter-spacing:.12em; text-transform:uppercase; }
`;

function html(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...NO_FRAME } });
}

/**
 * RFC 8628 §6.1: case-insensitive, punctuation and spaces ignored. Anything
 * outside the alphabet the codes are drawn from cannot be one of ours, so it is
 * refused here rather than looked up.
 */
export function normaliseUserCode(raw: string): string | null {
  const bare = raw.toUpperCase().replace(/[\s\-_.·]/g, '');
  if (bare.length !== 8) return null;
  for (const ch of bare) if (!USER_CODE_ALPHABET.includes(ch)) return null;
  return `${bare.slice(0, 4)}-${bare.slice(4)}`;
}

/**
 * Lookups per account, per instance. RFC 8628 §5.1 asks for a bound on
 * guessing; the space is 31^8 and every guess needs a signed-in account, so
 * this is a brake, not the defence. Per-process, like lib/rate-limit.ts.
 */
const LOOKUPS_PER_WINDOW = 30;
const LOOKUP_WINDOW_MS = 600_000;
const lookups = new Map<string, number[]>();
function lookupAllowed(userId: string, now = Date.now()): boolean {
  const recent = (lookups.get(userId) ?? []).filter((t) => now - t < LOOKUP_WINDOW_MS);
  if (recent.length >= LOOKUPS_PER_WINDOW) {
    lookups.set(userId, recent);
    return false;
  }
  recent.push(now);
  lookups.set(userId, recent);
  if (lookups.size > 10_000) lookups.clear();
  return true;
}

function entryPage(origin: string, email: string, problem: string | null, typed = ''): string {
  const err = problem ? `<p class="problem" id="code-error" role="alert">${esc(problem)}</p>` : '';
  return page(
    'Connect a device',
    `<div class="pair" aria-hidden="true"><span class="icon">?</span><span class="swap">⇄</span><span class="icon">${MARK}</span></div>
<h1>Connect a device to Convertlyft</h1>
<p>Type the code your device shows. You choose which site it can read on the next screen. Nothing is shared until you press Allow.</p>
<form method="get" action="${esc(origin)}${DEVICE_PAGE_PATH}">
  <section class="card">
    <label class="field"><span>Code</span><input class="code-input" type="text" name="user_code" value="${esc(typed)}" placeholder="ABCD-2345" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="16" required${problem ? ' aria-invalid="true" aria-describedby="code-error"' : ''}></label>
    ${err}
    <div class="row"><button type="submit" class="primary">Continue</button></div>
  </section>
</form>
<p class="muted">Signed in as ${esc(email)}.</p>`,
    EXTRA_STYLE,
  );
}

function approvalPage(input: {
  origin: string;
  email: string;
  userCode: string;
  clientId: string;
  scopes: readonly ApiScope[];
  workspaces: Awaited<ReturnType<typeof consentWorkspaces>>;
  blob: string;
}): string {
  const { origin, email, userCode, clientId, scopes, workspaces, blob } = input;
  const see = scopes
    .filter((s) => !isWriteScope(s))
    .map((s) => `<li><details><summary>${EYE}<span>${esc(SCOPE_SENTENCE[s])}</span></summary><code>${esc(s)}</code></details></li>`)
    .join('');
  // CVL-887: a box only for a write a device approval can grant (DEVICE_GRANTABLE_WRITES), under the web consent screen's
  // own words (request.ts OPT_IN_LABEL). Any other write the device asked for is dropped without a box, as the web door
  // drops it: it used to get a box, "Also allow this", that granted nothing when ticked.
  const boxes = scopes.flatMap((s) => {
    const title = DEVICE_GRANTABLE_WRITES.includes(s) ? OPT_IN_LABEL[s] : undefined;
    return title ? [optIn(`allow:${s}`, title, s)] : [];
  });
  const can = boxes.length === 0 ? '' : `<section class="card"><h2>It can do</h2>${boxes.join('')}</section>`;
  return page(
    'Connect a device',
    `<div class="pair" aria-hidden="true"><span class="icon">?</span><span class="swap">⇄</span><span class="icon">${MARK}</span></div>
<h1>A device wants to read your Convertlyft site</h1>
<section class="card codebox"><p class="muted">Check that your device shows this code</p><strong class="usercode">${esc(userCode)}</strong></section>
<p class="who warn"><strong>Unverified app</strong> — only continue if you just started this yourself and the codes match. It calls itself “${esc(clientId)}”.</p>
<p class="muted">Signed in as ${esc(email)}. If you did not start this, press Deny — nothing has been granted.</p>
<form method="post" action="${esc(origin)}${DEVICE_PAGE_PATH}">
  <input type="hidden" name="device" value="${esc(blob)}">
  <section class="card"><h2>Which site?</h2>${workspaceRows(workspaces)}</section>
  <section class="card"><h2>It can see</h2><ul class="perms">${see}</ul></section>
  ${can}
  <p class="muted">If you allow this, the device gets a credential for the site you picked and nothing else. It lasts 90 days. You can see and revoke it at any time in <a href="${esc(origin)}${CONNECTED_APPS_PATH}">AI apps</a>.</p>
  <div class="row">
    <button type="submit" class="primary" name="decision" value="allow">Allow this device</button>
    <button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
  </div>
</form>`,
    EXTRA_STYLE,
  );
}

const START_AGAIN = 'Start again on your device to get a new code.';

export async function deviceGet(req: Request, deps: OauthDeps): Promise<Response> {
  const url = new URL(req.url);
  const origin = url.origin;
  const raw = url.searchParams.get('user_code');
  const userCode = raw === null ? null : normaliseUserCode(raw);

  const account = await deps.readAccount(req);
  const back = userCode === null ? DEVICE_PAGE_PATH : `${DEVICE_PAGE_PATH}?user_code=${encodeURIComponent(userCode)}`;
  if (account === null) {
    // Signed out: sign in, then come straight back with the code still in the
    // address (the readers of `next` accept this path; see gate-copy.js).
    const signIn = new URL('/app', deps.appOrigin);
    signIn.searchParams.set('next', back);
    return new Response(null, {
      status: 302,
      headers: { location: signIn.toString(), 'set-cookie': oauthNextCookie(back), ...NO_STORE },
    });
  }
  // H3 (authorize.ts signInAgain): an old sign-in signs in again first.
  if (!signedInRecently(account)) return signInAgain(deps, back);

  if (raw === null || raw.trim() === '') return html(200, entryPage(origin, account.email, null));
  if (userCode === null) {
    return html(400, entryPage(origin, account.email, 'That is not a code we issue. A code has 8 letters and digits, like ABCD-2345.', raw.slice(0, 16)));
  }
  if (!lookupAllowed(account.userId)) {
    return html(429, entryPage(origin, account.email, 'Too many codes tried in the last few minutes. Wait ten minutes, then try again.', userCode));
  }

  const pending = await findPendingDeviceCode(deps.db, userCode);
  if (pending === null) {
    return html(404, entryPage(origin, account.email, `We could not find that code, or it has already been used. ${START_AGAIN}`, userCode));
  }
  if (pending.expired) {
    return html(410, noticePage('That code has expired', `Codes last ten minutes. Nothing has been granted. ${START_AGAIN}`));
  }

  const workspaces = await consentWorkspaces(deps, account.userId, null);
  if (workspaces.length === 0) {
    return html(
      200,
      noticePage(
        'Add your site first',
        'This account has no site on Convertlyft yet, so there is nothing a device could read. Add your site, then open this page again with the same code. Nothing has been granted.',
        `<p><a href="${esc(origin)}/app/">Add your site</a></p>`,
      ),
    );
  }

  const blob = sealBlob({ userCode, userId: account.userId, exp: Date.now() + CONSENT_TTL_MS } satisfies DeviceBlob, deps.signingKey);
  return html(
    200,
    approvalPage({ origin, email: account.email, userCode, clientId: pending.clientId, scopes: pending.requestedScopes, workspaces, blob }),
  );
}

export async function devicePost(req: Request, deps: OauthDeps): Promise<Response> {
  const origin = new URL(req.url).origin;
  // A cross-site POST is refused before the body is read. Absent Origin is
  // allowed (some browsers omit it on same-origin form posts); the signed blob
  // below is the complete defence either way.
  const from = req.headers.get('origin');
  if (from !== null && from !== origin) {
    return html(403, noticePage('That form came from another site', 'Nothing has been granted. Open the code page on Convertlyft itself.'));
  }
  // CVL-990 F1, as `POST /api/tokens/device/approve`: a credential never mints one. This press authenticates by the
  // account cookie, so one that also presents an Authorization header (any scheme) grants nothing.
  if ((req.headers.get('authorization') ?? '').trim().length > 0) {
    return html(403, noticePage('This request carried a token', 'A token cannot approve a device: sign in and send this without an Authorization header. Nothing has been granted.'));
  }

  const form = new URLSearchParams(await req.text());
  const blob = openBlob<DeviceBlob>(form.get('device') ?? '', deps.signingKey);
  if (blob === null || typeof blob.userCode !== 'string' || typeof blob.userId !== 'string') {
    return html(400, noticePage('That form is no longer valid', `It may have expired. Nothing has been granted. ${START_AGAIN}`));
  }
  const account = await deps.readAccount(req);
  if (account === null || account.userId !== blob.userId) {
    return html(400, noticePage('That form was shown to a different account', 'Nothing has been granted. Sign in as the account that opened this page and try again.'));
  }

  const workspaces = await consentWorkspaces(deps, account.userId, null);
  const picked = form.get('workspace_id') ?? '';
  // MEMBERSHIP RE-CHECKED AGAINST THE DATABASE, never taken from the form.
  const seat = picked === '' ? null : await getMembership(deps.db, picked, account.userId);

  if (form.get('decision') !== 'allow') {
    // A denial binds the code to a workspace (device-codes.ts tenancy), so it
    // uses the picked one, else this account's first.
    const workspaceId = seat !== null ? picked : workspaces[0]?.workspace_id;
    if (workspaceId !== undefined) await denyDeviceCode(deps.db, { userCode: blob.userCode, workspaceId });
    return html(200, noticePage('Denied', 'Nothing has been granted. The device is told no, and you can close this page.'));
  }

  if (seat === null) {
    return html(400, noticePage('That site is not one of yours', `Nothing has been granted. ${START_AGAIN}`));
  }
  // The API access right, as `POST /api/tokens` and the device route require.
  if (!can(seat, 'api_access')) return html(403, noticePage(NO_API_ACCESS_TITLE, NO_API_ACCESS_DETAIL));
  if (needsSecondFactor(deps, account, seat.role)) {
    return html(403, noticePage('Two-step sign-in comes first', SECOND_FACTOR_DETAIL));
  }
  // H3 again at the press: the page may have been shown inside the window.
  if (!signedInRecently(account)) return signInAgain(deps, `${DEVICE_PAGE_PATH}?user_code=${encodeURIComponent(blob.userCode)}`);
  const allowWrites = [...form.keys()]
    .filter((k) => k.startsWith('allow:') && form.get(k) === '1')
    .map((k) => k.slice('allow:'.length) as ApiScope)
    .filter((s) => isWriteScope(s));
  const result = await approveDeviceCode(deps.db, {
    userCode: blob.userCode,
    workspaceId: picked,
    approvedBy: account.userId,
    seat,
    allowWrites,
  });
  if (!result.ok) {
    // CVL-887: when nothing asked for is a write this door can grant, no account could have allowed it, so the notice
    // must not send the reader to the site's owner. The code is still pending, so what it asked for can be read. A read
    // that fails keeps the old words: the refusal itself must still show.
    const asked =
      result.reason === 'no_grantable_scope'
        ? (await findPendingDeviceCode(deps.db, blob.userCode).catch(() => null))?.requestedScopes
        : undefined;
    const doorCannot = asked !== undefined && !asked.some((s) => DEVICE_GRANTABLE_WRITES.includes(s));
    const why: Record<typeof result.reason, [string, string]> = {
      not_found: ['We could not find that code', `Nothing has been granted. ${START_AGAIN}`],
      expired: ['That code has expired', `Codes last ten minutes. Nothing has been granted. ${START_AGAIN}`],
      already_decided: ['That code has already been used', `Each code works once. ${START_AGAIN}`],
      no_grantable_scope: doorCannot
        ? [
            'A device sign-in cannot grant this',
            'Everything the device asked for is a change that a device sign-in cannot grant, whoever approves it. Nothing has been granted.',
          ]
        : [
            'There is nothing this account can grant',
            'Everything the device asked for is a change this account does not have the right to make on that site. Nothing has been granted. Ask the site’s owner to approve it instead.',
          ],
    };
    const [title, detail] = why[result.reason];
    return html(result.reason === 'not_found' ? 404 : 409, noticePage(title, detail));
  }
  const name = workspaces.find((w) => w.workspace_id === picked)?.name ?? 'the site you picked';
  // CVL-887: "and nothing else" was false after a write was ticked and granted. Each granted write is named by its box
  // title, quoted and joined as request.ts's missing-permission message does.
  const ticked = result.grantedScopes.flatMap((s) => OPT_IN_LABEL[s] ?? []);
  const does = ticked.length === 0 ? 'nothing else' : `make the changes you ticked: "${ticked.join('" and "')}"`;
  return html(
    200,
    noticePage(
      'Device connected',
      `Go back to your device: it picks up its credential within a few seconds. It can read ${name} and ${does}.`,
      `<p class="muted">You can see and revoke it at any time in <a href="${esc(origin)}${CONNECTED_APPS_PATH}">AI apps</a>.</p>`,
    ),
  );
}
