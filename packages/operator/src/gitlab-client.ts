import type { GoogleTransport } from './google-transport';
import type { PullRequestClient, RepoTarget } from './repo-pr';
import { vendorUrl } from './vendor-endpoints';

/**
 * CVL-17 — the second `PullRequestClient`, over GitLab REST v4.
 *
 * NO INTERFACE CHANGE, and that is the ticket's own acceptance criterion:
 * `gitTarget` in `lib/deploy-target.ts` is written against
 * `PullRequestClient`, never against GitHub, so the whole of `openFixPr` —
 * the branch naming, the idempotency, the CVL-88 diff guard, the refusal
 * words — is reused as it stands. A merge request is the GitLab shape of a
 * pull request; nothing else in the seam moves.
 *
 * NO `glab` CLI and no SDK: creating a merge request is one HTTP request, and
 * this loop's contract forbids `npm install` outright.
 *
 * CUSTODY IS PIPEDREAM'S, not ours (owner decision 2026-08-13). GitLab access
 * tokens live two hours and their refresh tokens ROTATE — using one
 * invalidates both — so the vault holds them and this file is handed a bearer
 * that is already fresh. It caches nothing and refreshes nothing: a client
 * that cached would be a second copy of a rotation Pipedream already owns, and
 * the first one to write back would invalidate the other.
 *
 * THREE PLACES GITLAB IS NOT GITHUB, all of them load-bearing:
 *
 *  1. The project is addressed by its URL-ENCODED FULL PATH — `group/project`
 *     becomes `group%2Fproject` as ONE path segment. GitHub's `/{owner}/{repo}`
 *     is two segments; encoding GitLab's the same way 404s.
 *  2. A file path is likewise encoded WHOLE, slashes included. GitHub encodes
 *     per segment and keeps the `/`. Getting this backwards on either host is
 *     a 404 that reads exactly like "the file is not there".
 *  3. A draft is a TITLE CONVENTION (`Draft: …`), not a request field. Sending
 *     `draft: true` to GitLab is silently ignored, which would open a
 *     ready-to-merge merge request against a customer's repository — the one
 *     thing this seam promises never to do.
 */

/**
 * A GitLab call that failed with an auth-class status.
 *
 * The vault hands out a credential and the request is made some milliseconds
 * later; in between, the owner can revoke the authorization from their own
 * GitLab settings. GitLab answers `401` and the caller has to be able to tell
 * that from "GitLab is having a bad afternoon" — the same distinction
 * `GitHubTokenError` exists for on the native path, and the same one
 * `connect-vault`'s five outcomes are built on. A bare `Error` forces that
 * decision to be made by regex over a message, which is the shape this module
 * already refuses everywhere else.
 *
 * `body` is GitLab's error JSON. It is carried for triage and never logged by
 * a route — the request failed, so it holds no credential of ours.
 */
export class GitLabAuthError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`gitlab request refused: ${status}`);
    this.name = 'GitLabAuthError';
  }
}

/** The project as ONE encoded segment. `owner` may itself contain slashes —
 *  GitLab groups nest — so the two halves are rejoined before encoding rather
 *  than encoded apart. */
function projectId(target: RepoTarget): string {
  return encodeURIComponent(`${target.owner}/${target.repo}`);
}

/** A repository file path as ONE encoded segment, slashes included. This is
 *  the opposite of `github-app-client`'s `encodePath`, deliberately: GitLab
 *  reads the path as a single URL parameter. */
function encodeFilePath(path: string): string {
  return encodeURIComponent(path);
}

/**
 * CVL-17 — a `PullRequestClient` for GitLab, built from a bearer the vault
 * already resolved.
 *
 * `fetchImpl` is injected so this needs no live project and no network to
 * test, the same shape `createGitHubClientFromToken` uses.
 */
export function createGitLabClient(token: string, fetchImpl: typeof fetch = fetch): PullRequestClient {
  async function gl(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetchImpl(vendorUrl('gitlab', path), {
      signal: AbortSignal.timeout(30_000), // CVL-462: a default bound; a caller's own signal wins
      ...init,
      headers: {
        // Bearer, not PRIVATE-TOKEN: the vault brokers an OAuth token. A
        // personal access token would work on this header too, and we never
        // hold one.
        Authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    // 403 is in here with 401 on purpose. GitLab answers 403 for a token whose
    // scope was narrowed as well as for a member who lost access — both are
    // the owner's own action on their own project, which is what
    // `needs_reauth` means, and neither is an outage.
    if (res.status === 401 || res.status === 403) {
      throw new GitLabAuthError(res.status, await res.text().catch(() => ''));
    }
    return res;
  }

  return {
    async readFile(target: RepoTarget, path: string): Promise<string | null> {
      const res = await gl(
        `/projects/${projectId(target)}/repository/files/${encodeFilePath(path)}?ref=${encodeURIComponent(target.base)}`,
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`readFile ${path} failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { content: string; encoding?: string };
      // GitLab answers base64 by default and says so in `encoding`. The field
      // is honoured rather than assumed: a project served as `text` would
      // otherwise be base64-decoded into garbage and handed to the diff guard
      // as if it were the file.
      return body.encoding === 'text'
        ? body.content
        : Buffer.from(body.content, 'base64').toString('utf8');
    },

    async branchExists(target: RepoTarget, branch: string): Promise<boolean> {
      const res = await gl(
        `/projects/${projectId(target)}/repository/branches/${encodeURIComponent(branch)}`,
      );
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`branchExists ${branch} failed: ${res.status} ${await res.text()}`);
      return true;
    },

    async createBranch(target: RepoTarget, branch: string): Promise<void> {
      // One call, not two: GitLab resolves `ref` itself, so unlike GitHub
      // there is no base-sha read to do first.
      const res = await gl(`/projects/${projectId(target)}/repository/branches`, {
        method: 'POST',
        body: JSON.stringify({ branch, ref: target.base }),
      });
      if (!res.ok) throw new Error(`createBranch ${branch} failed: ${res.status} ${await res.text()}`);
    },

    async putFile(
      target: RepoTarget,
      branch: string,
      path: string,
      content: string,
      message: string,
    ): Promise<void> {
      // CREATE is POST and UPDATE is PUT, and GitLab refuses the wrong one
      // with a 400 — there is no upsert. Which verb applies is decided by
      // reading the file ON THE BRANCH, not on the base: `openFixPr` may have
      // written this same path already in this run.
      const url = `/projects/${projectId(target)}/repository/files/${encodeFilePath(path)}`;
      const existing = await gl(`${url}?ref=${encodeURIComponent(branch)}`);
      const method = existing.ok ? 'PUT' : 'POST';
      const res = await gl(url, {
        method,
        body: JSON.stringify({
          branch,
          content,
          commit_message: message,
          encoding: 'text',
        }),
      });
      if (!res.ok) throw new Error(`putFile ${path} failed: ${res.status} ${await res.text()}`);
    },

    async openDraftPr(
      target: RepoTarget,
      branch: string,
      title: string,
      body: string,
    ): Promise<{ url: string }> {
      const res = await gl(`/projects/${projectId(target)}/merge_requests`, {
        method: 'POST',
        body: JSON.stringify({
          source_branch: branch,
          target_branch: target.base,
          // GitLab's draft state IS this prefix. See the module comment: there
          // is no `draft` field to send, and a merge request without it is
          // ready to merge.
          title: `Draft: ${title}`,
          description: body,
        }),
      });
      if (!res.ok) throw new Error(`openDraftPr failed: ${res.status} ${await res.text()}`);
      const mr = (await res.json()) as { web_url: string };
      return { url: mr.web_url };
    },

    /**
     * The merge request on `branch`, however it ended up.
     *
     * `state=all` for the reason the GitHub client documents: `push()` asks
     * this when the BRANCH already exists, and a branch outlives the merge
     * request on it. Answering "none" for a merged one would report a change
     * that already shipped as never pushed.
     *
     * No owner prefix is needed here — `source_branch` is scoped to the
     * project by the URL, unlike GitHub's `head`, which needs `owner:branch`
     * or it silently matches everything.
     */
    async findPr(target: RepoTarget, branch: string): Promise<{ url: string } | null> {
      const res = await gl(
        `/projects/${projectId(target)}/merge_requests?state=all&source_branch=${encodeURIComponent(branch)}`,
      );
      if (!res.ok) return null;
      const list = (await res.json()) as Array<{ web_url: string }>;
      return list[0] ? { url: list[0].web_url } : null;
    },
  };
}

/**
 * CVL-17 — the projects this credential can actually open a merge request on.
 *
 * `min_access_level=30` is Developer, which is the floor for pushing a branch;
 * a Reporter can read the project and would be offered a picker entry that
 * fails at push time. `membership=true` keeps it to projects the person is
 * actually on rather than every public project on the instance.
 *
 * Returns `path_with_namespace`, which is exactly the `asset_ref` shape
 * `createGitLabClient` addresses a project by — the picker stores what the
 * client reads, with no reformatting in between.
 *
 * It rides the PROXY transport, like every other provider's picker, rather
 * than a raw token: the proxy injects the tenant's credential server-side and
 * needs no BYO OAuth client, so listing works in a state where pushing does
 * not. `GoogleTransport` is named for its first caller and is vendor-neutral
 * by its own documentation — a method, a URL and a body.
 */
export interface GitLabProject {
  id: string;
  label: string;
}

export async function gitlabListProjects(transport: GoogleTransport): Promise<GitLabProject[]> {
  const list = await transport.send<Array<{ path_with_namespace?: string; name_with_namespace?: string }>>({
    method: 'GET',
    url: vendorUrl('gitlab', '/projects?membership=true&min_access_level=30&per_page=100&order_by=path'),
  });
  return list
    .filter((p): p is { path_with_namespace: string; name_with_namespace?: string } =>
      typeof p.path_with_namespace === 'string' && p.path_with_namespace.length > 0,
    )
    .map((p) => ({ id: p.path_with_namespace, label: p.name_with_namespace || p.path_with_namespace }));
}

/**
 * The project's default branch — the base a merge request targets.
 *
 * Read rather than guessed, for the reason the GitHub push route already
 * records: guessing `main` opens a merge request against a branch that does
 * not exist on every project older than 2020. GitLab still defaults `master`
 * on old projects, so the guess is wrong more often here than there.
 */
export async function gitlabDefaultBranch(
  token: string,
  projectPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await fetchImpl(vendorUrl('gitlab', `/projects/${encodeURIComponent(projectPath)}`), {
    signal: AbortSignal.timeout(15_000), // CVL-462 row 22
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => null);
  // A refused CREDENTIAL is not an unreadable project. This is the first call
  // a push makes, so swallowing it to null would turn every revoked token into
  // "we could not read your project" and never reach the retry that criterion
  // 4 is about.
  if (res && (res.status === 401 || res.status === 403)) {
    throw new GitLabAuthError(res.status, await res.text().catch(() => ''));
  }
  if (!res?.ok) return null;
  const body = (await res.json().catch(() => null)) as { default_branch?: string } | null;
  return body?.default_branch ?? null;
}
