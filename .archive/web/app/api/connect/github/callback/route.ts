import { bindNativeConnection, getDb } from '@convertlyft/db';
import { authorizeWorkspace } from '../../../../../lib/auth';
import { verifyInstallState, verifyInstallationOwnership } from '../../../../../lib/github-install';
import { pipedreamEnvironment } from '../../../../../lib/pipedream';

/**
 * GET /api/connect/github/callback — GitHub sends the owner back here with an
 * `installation_id` and the `state` we started with (CVL-15).
 *
 * CVL-257 — CALLED FROM OUTSIDE THIS REPOSITORY. It is the GitHub App's
 * callback URL, registered with GitHub; the browser arrives from github.com.
 * No file here names it, which is the design.
 *
 * THIS IS A GET A BROWSER FOLLOWS, so it is the one route in this seam that
 * cannot use the same-origin CSRF guard: a top-level navigation from
 * github.com is cross-site by definition and refusing it would refuse the
 * flow. What stands in its place is stronger, and both halves are required:
 *
 *   1. The `state` must carry OUR signature and be under fifteen minutes old.
 *      Without it, an attacker links their own installation and then hands the
 *      victim a callback URL naming the victim's workspace and the attacker's
 *      installation — after which every pull request we open goes to the
 *      attacker's repository, signed by our App, on the victim's behalf.
 *   2. The signed-in person must still be the OWNER of the workspace the state
 *      names. The state proves this browser started the flow; the membership
 *      check proves they may finish it, and it is re-read here rather than
 *      trusted from fifteen minutes ago.
 *
 * A refusal REDIRECTS rather than answering JSON. A person is looking at this
 * in a browser window, and a bare `{"error":...}` is a dead end; the channels
 * page reads the reason and says what happened in words.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const back = (outcome: string): Response =>
    Response.redirect(new URL(`/app/channels?github=${outcome}`, url.origin), 303);

  const installationId = (url.searchParams.get('installation_id') ?? '').trim();
  // Digits only. It reaches a text column and a URL path segment, and a
  // validated shape at the boundary is cheaper than trusting either.
  if (!/^\d{1,20}$/.test(installationId)) return back('bad_installation');

  const state = verifyInstallState(url.searchParams.get('state'), Date.now());
  if (!state.ok) return back(state.reason === 'expired' ? 'expired' : 'bad_state');

  // Re-read, not remembered. Whoever is signed in NOW must be the owner of the
  // workspace the state names — a seat can change while a consent screen is
  // open, and the answer that matters is the one at the moment of the write.
  const authz = await authorizeWorkspace(req, state.workspaceId, 'connections');
  if (!authz.ok) return back('not_allowed');

  // THE THIRD CHECK, and the one round one was missing. The state proves this
  // browser started a flow; the membership check proves they may finish it;
  // NEITHER says the installation in the query string is theirs. Without this,
  // a found or guessed integer bound a stranger's installation into this
  // workspace and every later call minted a token for it from our App key.
  // Fails closed: unconfigured, no code, a refused exchange and a list that
  // does not contain the id all refuse the bind.
  const owns = await verifyInstallationOwnership(url.searchParams.get('code'), installationId);
  if (!owns.ok) return back(owns.reason === 'not_yours' ? 'not_yours' : 'unverified');

  const db = (await getDb()).rawDriver();
  await bindNativeConnection(
    db,
    state.workspaceId,
    'github',
    pipedreamEnvironment(),
    installationId,
  );
  // Connected, but with no repository chosen yet — the card's next step. The
  // vault answers `needs_selection` until one is picked, which is what stops
  // a push landing in a repository nobody named.
  return back('connected');
}
