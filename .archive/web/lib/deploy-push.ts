import { getDb, markNeedsReauth, markSnippetPushed } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from './auth';
import { gitTarget, type PushResult } from './deploy-target';
import { vaultCredentials, type VaultProvider } from './connect-vault';
import { pipedreamEnvironment } from './pipedream';
import { SHELL_PROBE_PATHS } from './snippet-inject';
import type { PullRequestClient, RepoTarget } from './repo-pr';
import type { RepoFile } from './reports/repo-framework';

/**
 * CVL-17 — the snippet-install push, once for every Git host.
 *
 * CVL-15 shipped this as the body of `POST /api/connect/github/push`. GitLab
 * needs the same steps in the same order — same-origin, owner-only, vault,
 * onboarding snapshot, default branch, shell probe, `gitTarget().push`, and the
 * two error shapes — and only a handful of things differ between the hosts.
 * Copying ninety lines to change five would give this product two ways to
 * build one tag, which is two ways for it to drift; that is the codebase's own
 * rule at `github/push/route.ts` and it applies to the route as much as to the
 * tag.
 *
 * WHAT STAYED IN THE ROUTE: nothing behavioural. Each route now names its host
 * and calls this. The authorization is still at the edge — `gitTarget` has no
 * authorization of its own and never should.
 */

/** The things a Git host answers differently. Everything else is shared. */
export interface GitHost {
  /** Which vault row holds this host's credentials. */
  provider: VaultProvider;
  /** The field the vault payload carries the bearer in. Named per host because
   *  the two custody paths mint different shapes: our own installation token,
   *  or Pipedream's brokered OAuth token. */
  tokenField: string;
  /** `asset_ref` split the way THIS host addresses a project. GitHub is
   *  `owner/repo`; a GitLab namespace nests, so its project is the last
   *  segment and everything before it is the namespace. */
  splitAssetRef(assetRef: string): { owner: string; repo: string } | null;
  client(token: string): PullRequestClient;
  /** The project's own default branch, or null when it cannot be read.
   *  Guessing `main` opens a request against a branch half the repositories
   *  older than 2020 do not have. */
  defaultBranch(token: string, assetRef: string): Promise<string | null>;
  /** One word for the log lines this path writes. */
  logTag: string;
  /**
   * Does this error mean the CREDENTIAL was refused, rather than the host
   * being unavailable? CVL-17's fourth and fifth criteria both live here: a
   * push spanning a token expiry must succeed without a reconnect prompt, and
   * a credential revoked between the vault handing it over and the request
   * being made must surface as `needs_reauth` rather than as our own product
   * being broken.
   *
   * OPTIONAL, and GitHub deliberately omits it: only the GitLab client throws
   * a typed auth error today, and inventing one for GitHub by matching on a
   * message is the shape `connect-vault` refuses outright. A host that cannot
   * tell says so by leaving this out, and every failure of its stays
   * `unavailable` — exactly the behaviour it had before this existed.
   */
  isAuthError?(error: unknown): boolean;
}

/** Enough of the repository to decide where the tag goes. A fixed probe list
 *  rather than a tree walk: the injector only ever writes to a shell file or
 *  an HTML page, so reading anything else would be reading a customer's
 *  repository for no reason. */
async function readRepo(
  client: PullRequestClient,
  target: RepoTarget,
  host: GitHost,
): Promise<RepoFile[]> {
  const files: RepoFile[] = [];
  for (const path of SHELL_PROBE_PATHS) {
    const content = await client.readFile(target, path).catch((error: unknown) => {
      // AN AUTH FAILURE IS NOT A MISSING FILE. Swallowing every error here
      // turns a refused credential into an empty repository, and an empty
      // repository is refused with "there is nowhere in your repository to put
      // the tag" — a confident wrong answer to an owner whose access was
      // simply revoked, and one that sends them to look at their code.
      if (host.isAuthError?.(error)) throw error;
      return null;
    });
    if (content !== null) files.push({ path, content });
  }
  return files;
}

/**
 * Open the snippet-install pull request on `host`.
 *
 * IT GOES THROUGH THE VAULT, not around it. `vaultCredentials` is what
 * resolves the token, advances `last_ok_at` and writes the ONE
 * `connection_usage` retrieval row. Building a client from a raw secret here
 * would mint a second token in a second cache and meter nothing.
 *
 * OWNER ONLY. Opening a pull request against the customer's own repository is
 * a write on their code; a read-only seat cannot start it.
 *
 * IT OPENS A DRAFT. A person merges it. Nothing here touches their live site.
 */
export async function pushSnippet(req: Request, host: GitHost): Promise<Response> {
  // NO same-origin check here — its CALLER makes it, deliberately. See the
  // note in either push route: `68-csrf-coverage` is a static read of a route
  // file, so a guard hidden in this module is a guard nothing can audit, and
  // the next host added would inherit silence instead of a red test.
  const authz = await authorizeSessionWorkspace(req, 'owner');
  if (!authz.ok) return authErrorResponse(authz);

  const vault = await vaultCredentials(authz.workspaceId, host.provider);
  if (vault.status !== 'credentials') {
    // The vault's own five outcomes, handed straight back. The card already
    // knows every one of these words and what to offer for each.
    return Response.json({ status: vault.status }, { status: 409 });
  }
  const token = (vault.credentials as Record<string, unknown>)[host.tokenField];
  if (typeof token !== 'string') {
    // The KEYS, never the values. A vault that answered `credentials` and then
    // carried a field under a name we did not expect is our own integration
    // being wrong about a vendor's payload, and this line is what makes the
    // first real connection say so instead of returning a silent 409.
    console.error(
      `[connect-${host.logTag}] credentials carried no ${host.tokenField}; keys:`,
      Object.keys(vault.credentials).join(','),
    );
    return Response.json({ status: 'unavailable' }, { status: 409 });
  }

  const assetRef = vault.asset_ref;
  const split = host.splitAssetRef(assetRef);
  if (!split) return Response.json({ status: 'unavailable' }, { status: 409 });

  // The same snapshot the onboarding surface reads, so the tag this opens a
  // pull request for is byte-identical to the one the wizard tells the owner
  // to paste. Two ways to build one tag is two ways for it to drift.
  const snapshot = await (await getDb()).onboardingSnapshot(authz.workspaceId);
  if (!snapshot) return Response.json({ status: 'unavailable' }, { status: 409 });

  /** One whole attempt on one credential: default branch, shell probe, push. */
  const attempt = async (bearer: string): Promise<PushResult | null> => {
    const base = await host.defaultBranch(bearer, assetRef);
    if (!base) return null;
    const client = host.client(bearer);
    const target: RepoTarget = {
      ...split,
      base,
      // The workspace's own address. Used by the guard only for rules that
      // write a URL into a page, which this one does not — passed rather than
      // invented so a future rule on this path inherits the real value.
      siteOrigin: snapshot.site_url ?? '',
    };
    const files = await readRepo(client, target, host);
    return gitTarget({ client, target, workspaceId: authz.workspaceId, files }).push({
      kind: 'snippet_install',
      publicKey: snapshot.public_key,
      // The funnel template decides whether the tag opts into ecommerce
      // autocapture. `installSnippet` owns that rule; this only hands it the fact.
      template: snapshot.funnel_template,
    });
  };

  // `openFixPr` throws on any non-ok vendor response, and the strings in those
  // errors are vendor strings. An owner pressing a button must never see one,
  // and a 500 here would be the product broken rather than the host being
  // unavailable — which is the honest word and one the card already knows.
  const unavailable = (error: unknown, at: string): Response => {
    console.error(
      `[connect-${host.logTag}] push failed (${at})`,
      error instanceof Error ? error.message : String(error),
    );
    return Response.json({ status: 'unavailable' }, { status: 502 });
  };

  const needsReauth = async (): Promise<Response> => {
    // The row flips so the card surfaces Reconnect — the same side effect
    // `vaultCredentials` has when PIPEDREAM refuses. Here it is the VENDOR
    // refusing instead, which the vault cannot see from where it stands.
    await markNeedsReauth(
      (await getDb()).rawDriver(),
      authz.workspaceId,
      host.provider,
      pipedreamEnvironment(),
    );
    return Response.json({ status: 'needs_reauth' }, { status: 409 });
  };

  let result: PushResult | null;
  try {
    result = await attempt(token);
  } catch (error) {
    if (!host.isAuthError?.(error)) return unavailable(error, 'first');
    // The credential was refused MID-PUSH. Resolve once more before deciding
    // anything: GitLab tokens live two hours and Pipedream rotates them
    // silently, so an expiry between the vault and the request is a fresh
    // token and the push simply succeeds — criterion 4, invisible to the
    // caller, with no reconnect prompt.
    //
    // A retry is safe BY CONSTRUCTION: the branch carries the change hash, so
    // a second attempt that finds it reports the request that already exists
    // rather than opening another. The extra `connection_usage` row is honest
    // — two retrievals really happened.
    const again = await vaultCredentials(authz.workspaceId, host.provider);
    const fresh =
      again.status === 'credentials'
        ? (again.credentials as Record<string, unknown>)[host.tokenField]
        : null;
    if (typeof fresh !== 'string') return needsReauth();
    try {
      result = await attempt(fresh);
    } catch (retryError) {
      // Refused twice, on two separately-resolved credentials. That is the
      // owner's own action on their own account, not weather — criterion 5.
      if (!host.isAuthError?.(retryError)) return unavailable(retryError, 'retry');
      return needsReauth();
    }
  }
  // The host could not name a default branch. Not an error we can explain, and
  // not one to guess past.
  if (!result) return Response.json({ status: 'unavailable' }, { status: 409 });

  // CVL-251 — START THE CLOCK. Only when something is actually waiting to be
  // merged: `refused` opened nothing, so there is nothing to confirm and a
  // wait recorded there would sit outstanding forever.
  //
  // `already_open` starts it too, and must: it is the branch that already
  // exists, so the request IS open and waiting. `markSnippetPushed` keeps the
  // FIRST timestamp, so a second press does not restart a clock that is
  // already running.
  //
  // The write never fails the response. The pull request is open on the
  // customer's host whatever our row says, and telling an owner the push
  // failed because we could not write a timestamp would be false.
  if (result.status !== 'refused') {
    await markSnippetPushed(
      (await getDb()).rawDriver(),
      authz.workspaceId,
      host.provider,
      pipedreamEnvironment(),
      new Date(),
    ).catch((error: unknown) => {
      console.error(
        `[connect-${host.logTag}] could not record the install wait`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  return Response.json(result, { status: result.status === 'refused' ? 409 : 200 });
}
