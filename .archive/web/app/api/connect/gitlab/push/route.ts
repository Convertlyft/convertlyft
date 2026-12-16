import { GitLabAuthError, createGitLabClient, gitlabDefaultBranch } from '../../../../../lib/gitlab-client';
import { pushSnippet, type GitHost } from '../../../../../lib/deploy-push';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/connect/gitlab/push — open the snippet-install MERGE REQUEST
 * (CVL-17).
 *
 * The caller that keeps `createGitLabClient` from being an orphan layer. It is
 * `lib/deploy-push`'s nine shared steps with four GitLab answers: which vault
 * row, which credential field, how a project path splits, and where the
 * default branch is read from. Nothing about the seam changes — a merge
 * request is the GitLab shape of a pull request, and `gitTarget` never knew
 * which host it was talking to.
 *
 * IT CANNOT SUCCEED TODAY, and that is stated rather than hidden: GitLab's
 * card is in `GATED_PROVIDERS`, so no `connections` row can exist for it until
 * the owner registers a BYO OAuth client and attaches it to the Pipedream
 * project. Until then `vaultCredentials` answers `disconnected` and this route
 * returns that word — the vault's own outcome, not an error we invented.
 */

const GITLAB: GitHost = {
  provider: 'gitlab',
  /**
   * Pipedream's OAuth credential field.
   *
   * NOT VERIFIED AGAINST A LIVE ACCOUNT — no GitLab account can exist in the
   * project until the BYO client is attached, so this is the documented shape
   * and not a measurement. It is why `pushSnippet` logs the KEYS it did find
   * (never a value) when the field is missing: the first real connection says
   * what the payload actually carries, in one line, instead of failing
   * silently for someone to guess at later.
   */
  tokenField: 'oauth_access_token',
  /**
   * A GitLab namespace NESTS — `group/subgroup/project` is one project. The
   * project is the last segment and everything before it is the namespace, so
   * `${owner}/${repo}` round-trips the full path the client encodes. Splitting
   * it GitHub-style would silently drop every segment after the second.
   */
  splitAssetRef(assetRef) {
    const cut = assetRef.lastIndexOf('/');
    if (cut <= 0 || cut === assetRef.length - 1) return null;
    return { owner: assetRef.slice(0, cut), repo: assetRef.slice(cut + 1) };
  },
  client: (token) => createGitLabClient(token),
  defaultBranch: (token, assetRef) => gitlabDefaultBranch(token, assetRef),
  logTag: 'gitlab',
  /**
   * A TYPE, never a message match. `createGitLabClient` raises this on 401 and
   * 403 and on nothing else — a 500 is explicitly not auth-class, because an
   * outage reading as a revocation is the failure `connect-vault`'s five
   * outcomes exist to prevent.
   */
  isAuthError: (error) => error instanceof GitLabAuthError,
};

export async function POST(req: Request): Promise<Response> {
  // THE GUARD STAYS IN THE ROUTE FILE, and that is not an oversight to tidy
  // away. `68-csrf-coverage` reads each route's own handler body plus helpers
  // declared beside it; a check moved into another module is a check it cannot
  // see. Moving this route's body into `lib/deploy-push` turned that guard red
  // — correctly — which is the whole reason it exists.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  return pushSnippet(req, GITLAB);
}
