/**
 * The GitHub OPERATIONS layer: resolve a repository target, open the snippet
 * install pull request, run the repository scan.
 *
 * These are NOT routes and this is not a `handle*Route` module. They are the
 * three things the owner-gated `/connect/github/{push,scan}` endpoints do once
 * the caller has already been authorised, and they are extracted for the same
 * reason `github-routes.ts` was: `server.ts` crossed this repo's 500-line cap.
 *
 * EVERYTHING HERE IS REACHED ONLY AFTER ITS CALLER'S `requireRole`, and that is
 * the opposite of `github-routes.ts` next door — which is deliberately mounted
 * with NO role check because github.com cannot present a cookie. The two files
 * must not be merged: one runs only for an authorized owner, the other only for
 * a caller proving itself with a signature. Written down because the distinction
 * is invisible from the function names.
 *
 * A PURE MOVE. No behaviour changed: the same 409 status vocabulary, the same
 * fail-closed branches, the same rule that vendor error strings are logged and
 * never sent to an owner, and the same `siteOrigin`-from-the-workspace-record
 * rule that stops a supplied patch naming its own destination.
 */

import type http from 'node:http';
import type { ConnectConfig, EnvMap } from './config.ts';
import { listConnections, markSnippetPushed, workspaceSnapshot, type PgDriver } from './connections-store.ts';
import { draftsFromRepoScan } from '../../../packages/db/src/proposal-producers.ts';
import type { MintOptions } from './connect-native.ts';
import { githubFor } from './github-custody.ts';
import { gitTarget, type PushResult } from './deploy-target.ts';
import { SHELL_PROBE_PATHS } from './snippet-inject.ts';
// C12: the scanner (and the TypeScript compiler under it) loads on the first scan.
import type { PullRequestClient, RepoTarget } from './repo-pr.ts';
import type { RepoFile } from './reports/repo-framework.ts';

export interface GithubOpsDeps {
  store: PgDriver;
  config: ConnectConfig;
  /** S14 — the Pipedream lane reads its broker configuration from here. */
  env: EnvMap;
  fetchImpl: typeof fetch;
  mintOpts: MintOptions;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/**
 * Shared preamble for push and scan: custody → client → repo target.
 *
 * S14: the client comes from `githubFor`, which reads the row's custody and
 * hands back the same interface on either lane — nothing below this line knows
 * which one it got.
 *
 * `named` is the repository a REQUEST asked for, when it asked for one. The
 * target is always the row's chosen repository and never the request's, so a
 * request naming a different one is not quietly redirected — it is refused
 * here, before the vault is read, a token minted or anything sent.
 */
async function resolveTarget(ws: string, res: http.ServerResponse, deps: GithubOpsDeps, named?: unknown) {
  const { store, config, json } = deps;
  if (named !== undefined) {
    const rows = await listConnections(store, ws, config.environment);
    if (rows.find((r) => r.provider === 'github')?.asset_ref !== named) {
      json(res, 409, { status: 'wrong_repository' });
      return null;
    }
  }
  const access = await githubFor(ws, deps);
  if (access.status !== 'credentials') {
    json(res, 409, { status: access.status });
    return null;
  }
  const [owner, repo] = access.asset_ref.split('/');
  if (!owner || !repo) {
    json(res, 409, { status: 'unavailable' });
    return null;
  }
  const snapshot = await workspaceSnapshot(store, ws);
  if (!snapshot) {
    json(res, 409, { status: 'unavailable' });
    return null;
  }
  // The repository's own default branch — guessing `main` fails on every
  // repo older than 2020, and reading it is one call the token covers.
  const meta = await access.request(`/repos/${owner}/${repo}`).catch(() => null);
  if (!meta?.ok) {
    json(res, 409, { status: 'unavailable' });
    return null;
  }
  const base = ((await meta.json()) as { default_branch?: string }).default_branch;
  if (!base) {
    json(res, 409, { status: 'unavailable' });
    return null;
  }
  // siteOrigin comes from the WORKSPACE RECORD and from nowhere else — never
  // from a finding (the party supplying a patch could name a competitor as
  // both source and destination).
  return { client: access.client, snapshot, target: { owner, repo, base, siteOrigin: snapshot.site_url ?? '' } };
}

/**
 * The connected repository with a client that can open a draft PR on it, or
 * the refusal to send — the same vault → token → target preamble push and
 * scan run, exposed for the content push (`content-routes.ts`), which lives
 * outside this file and must not grow its own copy of the resolution.
 */
export async function repoClientFor(
  ws: string,
  deps: Omit<GithubOpsDeps, 'json'>,
): Promise<{ client: PullRequestClient; target: RepoTarget } | { status: number; error: string }> {
  let refused: { status: number; error: string } | null = null;
  const res = {
    writeHead() { return res; },
    end() {},
  } as unknown as http.ServerResponse;
  const resolved = await resolveTarget(ws, res, {
    ...deps,
    json: (_res, status, body) => {
      const b = body as { status?: string };
      refused = { status, error: b?.status ?? 'unavailable' };
    },
  });
  if (!resolved) return refused ?? { status: 409, error: 'unavailable' };
  if (!resolved.snapshot.site_url) return { status: 409, error: 'no_site_url' };
  return {
    client: resolved.client,
    target: { ...resolved.target, siteOrigin: resolved.snapshot.site_url },
  };
}

/** Open the snippet-install DRAFT pull request. A person merges it. */
export async function push(
  ws: string,
  res: http.ServerResponse,
  deps: GithubOpsDeps,
  named?: unknown,
): Promise<void> {
  const { store, config, json } = deps;
  const resolved = await resolveTarget(ws, res, deps, named);
  if (!resolved) return;
  const client = resolved.client;

  // A fixed probe list rather than a tree walk: the injector only ever
  // writes to a shell file or an HTML page.
  const files: RepoFile[] = [];
  for (const path of SHELL_PROBE_PATHS) {
    const content = await client.readFile(resolved.target, path).catch(() => null);
    if (content !== null) files.push({ path, content });
  }

  let result: PushResult;
  try {
    result = await gitTarget({ client, target: resolved.target, workspaceId: ws, files }).push({
      kind: 'snippet_install',
      publicKey: resolved.snapshot.public_key,
      template: resolved.snapshot.funnel_template,
    });
  } catch (error) {
    // The strings in these errors are vendor strings; an owner pressing a
    // button must never see one.
    console.error('[connect-github] push failed', error instanceof Error ? error.message : String(error));
    return json(res, 502, { status: 'unavailable' });
  }

  // Start the install-confirmation clock only when something is actually
  // waiting to be merged. FIRST PUSH WINS; the write never fails the response.
  if (result.status !== 'refused') {
    await markSnippetPushed(store, ws, 'github', config.environment, new Date()).catch((error: unknown) => {
      console.error('[connect-github] could not record the install wait',
        error instanceof Error ? error.message : String(error));
    });
  }
  return json(res, result.status === 'refused' ? 409 : 200, result);
}

/** The repo scan: read ≤200 files, run the Tier-A guard rules, open one
 *  draft fix PR per (rule, file). DRAFTS — a person merges them. */
export async function scan(
  ws: string,
  res: http.ServerResponse,
  deps: GithubOpsDeps,
  named?: unknown,
): Promise<void> {
  const { json } = deps;
  const resolved = await resolveTarget(ws, res, deps, named);
  if (!resolved) return;
  if (!resolved.snapshot.site_url) return json(res, 409, { status: 'unavailable' });
  const client: PullRequestClient = resolved.client;
  const target: RepoTarget = { ...resolved.target, siteOrigin: resolved.snapshot.site_url };

  let outcome;
  try {
    const { scanRepository } = await import('./reports/repo-scan-run.ts');
    outcome = await scanRepository(client, target);
  } catch (error) {
    console.error('[connect-github] scan failed', error instanceof Error ? error.message : String(error));
    return json(res, 502, { status: 'unavailable' });
  }
  if (outcome.status === 'cannot_list') return json(res, 409, { status: 'cannot_list' });

  // S18 — EVERY FINDING BECOMES A PROPOSAL, AND NOTHING ELSE HAPPENS.
  //
  // S17 put the findings in the queue and this scan ALSO opened a draft pull
  // request per batch as it went — the comment here named S18 as the ticket
  // that would stop it. It has: `runRepoScan` no longer takes a client, so a
  // scan cannot write to a repository at all, and approving the proposal is
  // what opens the pull request.
  //
  // WHY THAT ORDER MATTERS AND IS NOT BOOKKEEPING. A scan that opens pull
  // requests changes somebody's repository because a cron fired, and the
  // findings then existed in two places — an open PR and a queued proposal —
  // where one decision could be made twice and recorded neither time.
  //
  // A FAILURE HERE NOW FAILS THE SCAN'S OWN PRODUCT, so it is no longer
  // swallowed: before, the pull requests were already open and the queue was a
  // second copy; now the queue is the only place a finding lands, and a scan
  // that reports "scanned 40 files" while having stored nothing is a scan that
  // told an owner it did something it did not do.
  let queued = 0;
  try {
    queued = (await draftsFromRepoScan(
      deps.store,
      ws,
      outcome.batches.flatMap((b) =>
        b.findings.map((f) => ({
          ruleId: f.ruleId,
          path: f.path,
          what: f.summary,
        })),
      ),
    )).length;
  } catch (error) {
    console.error('[connect-github] could not queue the scan findings',
      error instanceof Error ? error.message : String(error));
    return json(res, 500, { status: 'not_queued' });
  }

  // Projected, never spread: a finding's patch carries the customer's whole
  // source file, which a JSON response has no reason to carry.
  //
  // `queued`, NOT `prs`. The key changed with the behaviour rather than being
  // kept as a familiar name over a different meaning: a caller still reading
  // `prs` gets `undefined` and fails, which is the right way to find out that
  // a scan no longer opens pull requests.
  return json(res, 200, {
    scanned: outcome.scanned,
    skipped: outcome.skipped,
    truncated: outcome.truncated,
    complete: outcome.complete,
    queued,
    findings: outcome.batches.map((b) => ({
      rule: b.findings[0]?.ruleId ?? null,
      file: b.findings[0]?.path ?? null,
    })),
  });
}
