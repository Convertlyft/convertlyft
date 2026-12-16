import type http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftProposal, sendForApproval } from '../../../packages/db/src/proposals.ts';
import { draftErrorFix, openErrorFix } from '../lib/error-fix-draft.ts';
import { handleFixRoute } from '../lib/fix-routes.ts';
import { createGitHubClient } from '../lib/github-app-client.ts';
import { CART, CART_PATH, DIFF, FIXED, PR_URL, TARGET, fakeHost, fx, newFp, stubModel } from './error-fix-fixtures.ts';

/**
 * Task 16 — approving a "Draft a fix" proposal opens a DRAFT pull request on
 * `convertlyft/error-<first 8 hex>` (Ruling R3), the branch Task 11's webhook matches on merge. The stored
 * diff is replayed against the base branch as it stands, and the guard judges it again there.
 *
 * Fix round 1: the branch is per error, not per draft, so a branch that already exists is linked only
 * when its pull request is OPEN and it holds exactly the approved bytes; otherwise the owner is told
 * what to do and nothing is opened.
 */

beforeAll(() => fx.open());
afterAll(() => fx.close());

// ── approval ───────────────────────────────────────────────────────────────────────────────────────

async function approve(proposalId: string, host: ReturnType<typeof fakeHost>) {
  let status = 0;
  let body = '';
  const res = { writeHead: (s: number) => { status = s; return res; }, end: (b: string) => { body = b; } } as unknown as http.ServerResponse;
  const req = { method: 'POST' } as http.IncomingMessage;
  await handleFixRoute(req, res, new URL('http://x/connect/fixes/approve'), {
    store: fx.driver,
    readJson: async () => ({ ws: fx.ws, proposal: proposalId }),
    workspaceFrom: () => fx.ws,
    requireRole: async () => ({ ok: true }) as never,
    errorFix: (_ws, proposal) => openErrorFix(host.client, TARGET, proposal),
  });
  return { status, body: JSON.parse(body) as Record<string, any> };
}

describe('approving the proposal opens a draft pull request', () => {
  it('on convertlyft/error-<first 8 hex>, carrying the fixed file and naming the rule', async () => {
    const fp = await fx.issueWithStack();
    const host = fakeHost({ [CART_PATH]: CART });
    const drafted = await draftErrorFix(fx.depsWith(stubModel(DIFF), host), fx.ws, fp);
    if (!drafted.ok) throw new Error(drafted.error);
    const { status, body } = await approve(drafted.proposalId, host);
    expect(status).toBe(200);
    expect(body.status).toBe('applied');
    expect(body.repo).toMatchObject({ opened: true, url: 'https://github.com/acme/shop/pull/7' });
    expect(host.calls.branches).toEqual([`convertlyft/error-${fp.slice(0, 8)}`]);
    expect(host.calls.puts).toEqual([{ path: CART_PATH, content: FIXED }]);
    expect(host.calls.prs).toHaveLength(1);
    expect(host.calls.prs[0]!.branch).toBe(`convertlyft/error-${fp.slice(0, 8)}`);
    expect(host.calls.prs[0]!.body).toContain('under rule `error-fix`');
    expect(host.calls.prs[0]!.body).toContain('Draft only');
    expect((await fx.proposalsFor(fp))[0]!.status).toBe('applied');
  });

  it('opens nothing when the file changed after the draft, and says so', async () => {
    const fp = await fx.issueWithStack();
    const drafted = await draftErrorFix(fx.depsWith(stubModel(DIFF), fakeHost({ [CART_PATH]: CART })), fx.ws, fp);
    if (!drafted.ok) throw new Error(drafted.error);
    const moved = fakeHost({ [CART_PATH]: CART.replace('useCart();', 'useBasket();') });
    const { body } = await approve(drafted.proposalId, moved);
    expect(body.status).toBe('approved');
    expect(body.repo).toEqual({ refused: 'vendor_failed', reason: expect.stringMatching(/changed after this fix was drafted/) });
    expect(moved.calls.branches).toEqual([]);
    expect((await fx.proposalsFor(fp))[0]!.status).toBe('apply_failed');
  });

  const drafted = async () => {
    const fp = await fx.issueWithStack();
    const out = await draftErrorFix(fx.depsWith(stubModel(DIFF), fakeHost({ [CART_PATH]: CART })), fx.ws, fp);
    if (!out.ok) throw new Error(out.error);
    return { fp, id: out.proposalId, branch: `convertlyft/error-${fp.slice(0, 8)}` };
  };
  const ALREADY = /A draft for this error already exists at https:\/\/github\.com\/acme\/shop\/pull\/7\. Close it and delete its branch to draft again\./;

  it('links the pull request already open on that branch, when the branch holds exactly this fix', async () => {
    const d = await drafted();
    const open = fakeHost({ [CART_PATH]: CART }, { pr: { branch: d.branch, state: 'open', files: { [CART_PATH]: FIXED } } });
    const { body } = await approve(d.id, open);
    expect(body.status).toBe('applied');
    expect(body.repo).toMatchObject({ opened: false, url: PR_URL });
    expect(open.calls.prs).toEqual([]);
  });

  // Fix round 1 (2a): `findPr` answers closed and merged pull requests too, and the branch is per
  // fingerprint — so "a branch exists" said nothing about whether THIS diff is anywhere a person can merge it.
  it('refuses when the pull request on that branch is closed, and says what to do', async () => {
    const d = await drafted();
    const closed = fakeHost({ [CART_PATH]: CART }, { pr: { branch: d.branch, state: 'closed', files: { [CART_PATH]: FIXED } } });
    const { body } = await approve(d.id, closed);
    expect(body.status).toBe('approved');
    expect(body.repo).toEqual({ refused: 'vendor_failed', reason: expect.stringMatching(ALREADY) });
    expect(closed.calls.prs).toEqual([]);
    expect((await fx.proposalsFor(d.fp))[0]!.status).toBe('apply_failed');
  });

  it('refuses when the open pull request carries an older draft, not this one', async () => {
    const d = await drafted();
    const stale = fakeHost({ [CART_PATH]: CART }, { pr: { branch: d.branch, state: 'open', files: { [CART_PATH]: CART.replace('useCart();', 'useCart(); // old try') } } });
    const { body } = await approve(d.id, stale);
    expect(body.repo).toEqual({ refused: 'vendor_failed', reason: expect.stringMatching(ALREADY) });
    expect(stale.calls.puts).toEqual([]);
    expect((await fx.proposalsFor(d.fp))[0]!.status).toBe('apply_failed');
  });

  // Fix round 1 (e): the stack an approval is judged against is read back from the stored proposal, so a
  // row edited to name a different stack must still meet the whole guard, at approval, on the base branch.
  it('refuses a stored proposal whose stack was tampered with', async () => {
    const tampered = async (framePaths: string[], path: string, before: string) => {
      const fp = newFp();
      const diff = [`--- a/${path}`, `+++ b/${path}`, '@@ -1,1 +1,1 @@', `-${before}`, '+changed'].join('\n');
      const { id } = await draftProposal(fx.driver, {
        workspaceId: fx.ws, fixIdentity: `error:${fp}`, title: 't', baseline: null, revertPlan: null, draftedBy: 'owner',
        detail: { source: 'error_fix', fingerprint: fp, frame_paths: framePaths, diff },
      });
      await sendForApproval(fx.driver, fx.ws, id);
      const host = fakeHost({ [path]: `${before}\n` });
      const { body } = await approve(id, host);
      expect(body.status, path).toBe('approved');
      expect(host.calls.branches, path).toEqual([]);
      return body.repo.reason as string;
    };
    expect(await tampered(['package.json'], 'package.json', '{}')).toMatch(/forbids this path/);
    expect(await tampered(['.GITHUB/workflows/x.js'], '.GITHUB/workflows/x.js', 'run()')).toMatch(/forbids this path/);
    expect(await tampered([CART_PATH], 'src/other.tsx', 'x')).toMatch(/not one of the files named in this error's stack/);
    expect(await tampered([], CART_PATH, 'x')).toMatch(/no fix that can be opened/);
  });
});

describe('the GitHub client answers what the approval checks', () => {
  it('findPr says whether the pull request is open; readFileOnBranch reads that branch', async () => {
    const seen: string[] = [];
    const client = createGitHubClient(async (path) => {
      seen.push(path);
      if (path.includes('/pulls?')) return new Response(JSON.stringify([{ html_url: PR_URL, state: 'closed' }]), { status: 200 });
      if (path.includes('/contents/src/cart.tsx?ref=')) return new Response(JSON.stringify({ content: Buffer.from(FIXED).toString('base64') }), { status: 200 });
      return new Response('{}', { status: 404 });
    });
    expect(await client.findPr!(TARGET, 'convertlyft/error-1a2b3c4d')).toEqual({ url: PR_URL, state: 'closed' });
    expect(await client.readFileOnBranch!(TARGET, 'convertlyft/error-1a2b3c4d', CART_PATH)).toBe(FIXED);
    expect(seen).toContain(`/repos/acme/shop/contents/src/cart.tsx?ref=${encodeURIComponent('convertlyft/error-1a2b3c4d')}`);
    expect(await client.readFileOnBranch!(TARGET, 'convertlyft/error-1a2b3c4d', 'src/none.ts')).toBeNull();
  });
});
