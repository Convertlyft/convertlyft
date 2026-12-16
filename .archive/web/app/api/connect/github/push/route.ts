import { createGitHubClientFromToken } from '../../../../../lib/github-app-client';
import { pushSnippet, type GitHost } from '../../../../../lib/deploy-push';
import { assertSameOrigin } from '../../../../../lib/same-origin';
import { vendorUrl } from '../../../../../lib/vendor-endpoints';

/**
 * POST /api/connect/github/push — open the snippet-install pull request
 * (CVL-15).
 *
 * THIS IS THE SURFACE `push()` WAS MISSING. Round one shipped `DeployTarget`,
 * `GitTarget`, the injector and the guard rule with no caller anywhere outside
 * their own tests — an orphan layer, which fails review here whatever the
 * criteria say, and which also made the end-to-end criterion unrunnable even
 * with a real App credential, because the third step had nobody to press it.
 *
 * CVL-17 moved the nine shared steps into `lib/deploy-push`, unchanged, so
 * GitLab's route is the same nine and only what is GitHub-specific is here.
 */

const GITHUB: GitHost = {
  provider: 'github',
  // Native custody: `connect-native.nativeCredentials` mints this, and it is
  // the one minter — see `github-app-client.createGitHubClientFromToken`.
  tokenField: 'installation_token',
  splitAssetRef(assetRef) {
    const [owner, repo] = assetRef.split('/');
    return owner && repo ? { owner, repo } : null;
  },
  client: (token) => createGitHubClientFromToken(token),
  async defaultBranch(token, assetRef) {
    // One call the token already covers. Guessing `main` would open a pull
    // request against a branch that does not exist on every repo older than 2020.
    const meta = await fetch(vendorUrl('github', `/repos/${assetRef}`), {
      signal: AbortSignal.timeout(10_000), // CVL-400
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    }).catch(() => null);
    if (!meta?.ok) return null;
    return ((await meta.json()) as { default_branch?: string }).default_branch ?? null;
  },
  logTag: 'github',
};

export async function POST(req: Request): Promise<Response> {
  // THE GUARD STAYS IN THE ROUTE FILE, and that is not an oversight to tidy
  // away. `68-csrf-coverage` reads each route's own handler body plus helpers
  // declared beside it; a check moved into another module is a check it cannot
  // see. Moving this route's body into `lib/deploy-push` turned that guard red
  // — correctly — which is the whole reason it exists.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  return pushSnippet(req, GITHUB);
}
