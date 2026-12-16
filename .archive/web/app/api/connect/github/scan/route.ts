import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { createGitHubClientFromToken } from '../../../../../lib/github-app-client';
import { vaultCredentials } from '../../../../../lib/connect-vault';
import { assertSameOrigin } from '../../../../../lib/same-origin';
import { vendorUrl } from '../../../../../lib/vendor-endpoints';
import { scanRepository } from '../../../../../lib/reports/repo-scan-run';

/**
 * POST /api/connect/github/scan — the SEO repo scan, on the owner's own
 * repository (CVL-233).
 *
 * THIS IS THE CALLER `runRepoScan` NEVER HAD. CVL-93 shipped the scanner, the
 * guard rules and the pull-request client; CVL-98 shipped the content loop;
 * CVL-151 shipped the CRO rule ids. All three merged green and every one of
 * them was unreachable — imported by nothing but its own tests — so no draft
 * pull request had ever been opened and none could be. That is an orphan
 * layer, which fails review here whatever the criteria say.
 *
 * WHY A ROUTE AN OWNER PRESSES, and not the other two shapes CVL-233 offered:
 *
 *   An operator run type would have made an orphan call an orphan. Nothing in
 *   production enqueues an operator run today (`operator_runs` is empty and
 *   the scheduler is not wired to a tenant), so `fix` would have joined
 *   `audit`/`verdict`/`propose` in a set nothing reaches.
 *
 *   A nightly job over connected repositories walks a table with no rows —
 *   `connections` holds none — so it would ship as a timer that provably does
 *   nothing, and "did it fire?" would be unanswerable for the same reason the
 *   capture cron's absence stayed hidden for this project's life.
 *
 *   A person pressing a button is reachable the day a credential exists, and
 *   it is reachable BY THAT PERSON, which is the only observation that closes
 *   this. It is also the shape CVL-15's snippet push already took, so the
 *   channels card gains a second button rather than a second machine.
 *
 * IT IS THE SAME FIVE STEPS AS `github/push`, IN THE SAME ORDER, and
 * deliberately: same-origin, owner-only, vault, snapshot, default branch. The
 * two differ in one line — what they do with the client once they have it.
 *
 * OWNER ONLY. Opening pull requests against a customer's own repository is a
 * write on their code; a read-only seat cannot start it.
 *
 * IT OPENS DRAFTS. A person merges them. Nothing here touches their live site.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'repo_write');
  if (!authz.ok) return authErrorResponse(authz);

  const vault = await vaultCredentials(authz.workspaceId, 'github');
  if (vault.status !== 'credentials') {
    // The vault's own five outcomes, handed straight back. The card already
    // knows every one of these words and what to offer for each.
    return Response.json({ status: vault.status }, { status: 409 });
  }
  const token = (vault.credentials as { installation_token?: unknown }).installation_token;
  if (typeof token !== 'string') {
    return Response.json({ status: 'unavailable' }, { status: 409 });
  }

  const [owner, repo] = vault.asset_ref.split('/');
  if (!owner || !repo) {
    return Response.json({ status: 'unavailable' }, { status: 409 });
  }

  // `siteOrigin` comes from the WORKSPACE RECORD and from nowhere else. Every
  // rule that writes a URL into a customer's page is checked against it, and
  // `RepoTarget` documents why deriving it from a finding is the one thing
  // that must never happen: the party supplying the patch supplies the
  // finding, so it could name a competitor as both.
  const snapshot = await (await getDb()).onboardingSnapshot(authz.workspaceId);
  if (!snapshot?.site_url) return Response.json({ status: 'unavailable' }, { status: 409 });

  const client = createGitHubClientFromToken(token);
  // The repository's own default branch. Guessing `main` would scan a branch
  // that does not exist on every repo older than 2020, and reading it is one
  // call the token already covers.
  const meta = await fetch(vendorUrl('github', `/repos/${owner}/${repo}`), {
    signal: AbortSignal.timeout(10_000), // CVL-400
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  }).catch(() => null);
  if (!meta?.ok) return Response.json({ status: 'unavailable' }, { status: 409 });
  const base = ((await meta.json()) as { default_branch?: string }).default_branch;
  if (!base) return Response.json({ status: 'unavailable' }, { status: 409 });

  const target = { owner, repo, base, siteOrigin: snapshot.site_url };

  let outcome;
  try {
    outcome = await scanRepository(client, target);
  } catch (error) {
    // `openFixPr` throws on any non-ok GitHub response and the strings in
    // those errors are vendor strings. An owner pressing a button must never
    // see one, and a 500 here would read as the product being broken rather
    // than GitHub being unavailable.
    console.error('[connect-github] scan failed', error instanceof Error ? error.message : String(error));
    return Response.json({ status: 'unavailable' }, { status: 502 });
  }

  if (outcome.status === 'cannot_list') {
    return Response.json({ status: 'cannot_list' }, { status: 409 });
  }

  // PROJECTED, never spread. `TierAFinding.patch.content` is the customer's
  // own source with our edit applied — a whole file, and not something a JSON
  // response to a browser has any reason to carry. What the card shows is the
  // rule, the file and the link.
  return Response.json({
    status: 'scanned',
    scanned: outcome.scanned,
    skipped: outcome.skipped,
    truncated: outcome.truncated,
    complete: outcome.complete,
    opened: outcome.opened.map((o) => ({
      rule_id: o.findings[0]?.ruleId ?? null,
      path: o.findings[0]?.path ?? null,
      findings: o.findings.length,
      opened: o.result.opened,
      reason: o.result.reason,
      url: o.result.url ?? null,
    })),
    suggestions: outcome.suggestions.map((s) => ({
      check_id: s.checkId,
      path: s.path,
      summary: s.summary,
    })),
  });
}
