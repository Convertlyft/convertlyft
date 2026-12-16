// DEVICE-CODE SIGN-IN (RFC 8628) against convertlyft.example.
//
//   POST /api/tokens/device/code   -> device_code, user_code, verification_uri(_complete), interval
//   the person opens the page, signs in, picks the site and presses Allow
//   POST /api/tokens/device/token  -> authorization_pending | slow_down | access_denied |
//                                      expired_token | invalid_grant | { access_token }
//
// The token comes back once. It is returned to the caller and never logged.

/** The read scopes, the same set the OAuth door grants by default
 *  (apps/mcp-server/lib/oauth/request.ts DEFAULT_SCOPES; the test pins them equal). */
export const READ_SCOPES = [
  'workspaces:read',
  'reports:read',
  'sessions:read',
  'replays:read',
  'issues:read',
  'board:read',
  'changes:read',
  'proposals:read',
  'memory:read',
];

export const CLIENT_ID = 'convertlyft-cli';

export class SignInError extends Error {}

function isHttps(address) {
  try {
    return new URL(String(address)).protocol === 'https:';
  } catch {
    return false;
  }
}

async function postJson(fetchImpl, url, body) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    // An answer with no JSON is judged by its status alone.
  }
  return { status: res.status, json };
}

/**
 * Run the whole flow. `say` prints a line for the person; `openUrl` tries to
 * open the browser (a failure is fine — the address is printed anyway).
 */
export async function deviceSignIn({ api, fetchImpl = fetch, sleep, openUrl, say, now = Date.now, scopes = READ_SCOPES }) {
  const asked = await postJson(fetchImpl, `${api}/api/tokens/device/code`, { client_id: CLIENT_ID, scopes });
  if (asked.status !== 200 || typeof asked.json.device_code !== 'string') {
    throw new SignInError(`Could not start sign-in (${asked.status}${asked.json.error ? `: ${asked.json.error}` : ''}).`);
  }
  const { device_code: deviceCode, user_code: userCode, verification_uri: uri, verification_uri_complete: complete } = asked.json;
  // The address is handed to the system's URL handler, which would run a file: or custom-scheme
  // address as readily as a web page — so only an https one is printed or opened.
  if (!isHttps(uri) || (complete != null && !isHttps(complete))) {
    throw new SignInError('The sign-in server sent an address that is not an https address, so it was not opened. Nothing was changed.');
  }
  let interval = Number(asked.json.interval) > 0 ? Number(asked.json.interval) : 5;
  const deadline = now() + (Number(asked.json.expires_in) > 0 ? Number(asked.json.expires_in) : 600) * 1000;

  say('');
  say(`Sign in: open ${uri}`);
  say(`and check the code ${userCode}`);
  say('');
  try {
    await openUrl(complete ?? uri);
  } catch {
    // Printed above; nothing else to do.
  }
  say('Waiting for you to press Allow…');

  while (now() < deadline) {
    await sleep(interval * 1000);
    let polled;
    try {
      polled = await postJson(fetchImpl, `${api}/api/tokens/device/token`, { device_code: deviceCode, client_id: CLIENT_ID });
    } catch {
      continue; // A network blip; the code is still good until the deadline.
    }
    if (polled.status === 200 && typeof polled.json.access_token === 'string') {
      return { token: polled.json.access_token, scope: String(polled.json.scope ?? '') };
    }
    switch (polled.json.error) {
      case 'authorization_pending':
        if (Number(polled.json.interval) > 0) interval = Number(polled.json.interval);
        break;
      case 'slow_down':
        interval = Number(polled.json.interval) > interval ? Number(polled.json.interval) : interval + 5;
        break;
      case 'access_denied':
        throw new SignInError('Sign-in was denied in the browser. Nothing was changed.');
      case 'expired_token':
        throw new SignInError('The code expired before it was approved. Run init again for a new one.');
      default:
        if (polled.status >= 500 || polled.status === 429) break; // ours, or busy: keep waiting
        throw new SignInError(`Sign-in failed (${polled.status}${polled.json.error ? `: ${polled.json.error}` : ''}).`);
    }
  }
  throw new SignInError('The code expired before it was approved. Run init again for a new one.');
}

/** The site the token reads, through the REST twin of cvl_workspaces_list
 *  (a device token is bound to one). Null if it cannot say. */
export async function connectedSite({ api, fetchImpl = fetch, token }) {
  try {
    const res = await fetchImpl(`${api}/api/tools/cvl_workspaces_list`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (res.status !== 200) return null;
    const site = (await res.json())?.workspaces?.[0];
    return site && typeof site.name === 'string' ? { name: site.name, site_url: site.site_url ?? null } : null;
  } catch {
    return null;
  }
}
