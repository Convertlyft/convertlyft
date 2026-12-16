import { describe, expect, it } from 'vitest';
import { applyMetadataFix, branchKeyFor, closeMetadataFix } from '../lib/repo-apply';
import { detectFramework } from '../lib/reports/repo-framework';
import type { RepoTarget } from '../lib/repo-pr';

/**
 * S18 — WHAT AN APPROVAL ACTUALLY DOES TO SOMEBODY ELSE'S REPOSITORY.
 *
 * Three properties, and each is here because the cheap version of it is wrong:
 *
 *   `applied` MEANS READ BACK. Not "the API did not throw". A state that means
 *   "the request returned 200" means nothing the morning a host accepts a
 *   write and drops it, and the whole queue is built on the state meaning
 *   something.
 *
 *   A REPEAT APPROVAL LINKS THE OPEN PULL REQUEST. It does not open a second
 *   one and it does not report a failure — an owner reading "already open" as
 *   an error is an owner who presses it again.
 *
 *   EVERYTHING PRODUCER-SUPPLIED IS INERT. The title and the body carry a
 *   drafted title, a page URL and a finding id into a document a person reads
 *   before merging, under our name.
 */

const TARGET: RepoTarget = {
  owner: 'someone',
  repo: 'their-site',
  base: 'main',
  siteOrigin: 'https://s.test',
};

const FILES = [
  { path: 'package.json', content: JSON.stringify({ dependencies: { next: '15.0.0' } }) },
  {
    // THE MULTI-LINE FORM, which is what Next's own templates emit and what
    // the diff guard's line rule can judge. The single-line form is refused —
    // see the test near the bottom of this file, which pins that it is refused
    // LOUDLY rather than silently producing nothing.
    path: 'app/pricing/page.tsx',
    content: "export const metadata = {\n  title: 'Pricing',\n  description: 'Old.',\n};\n",
  },
  { path: 'app/layout.tsx', content: "export const metadata = {\n  title: 'Site',\n};\n" },
];

/** A repository host that remembers what it was told, so a test can read the
 *  branch back exactly as the adapter does. */
function fakeHost(opts: { branches?: Set<string>; canFindPr?: boolean; canReadBranch?: boolean } = {}) {
  const branches = opts.branches ?? new Set<string>();
  const written = new Map<string, string>();
  const prs = new Map<string, string>();
  const calls = { openDraftPr: 0, closePr: 0 };
  const base = new Map(FILES.map((f) => [f.path, f.content]));
  const client: Record<string, unknown> = {
    async readFile(_t: RepoTarget, path: string) {
      return base.get(path) ?? null;
    },
    async branchExists(_t: RepoTarget, branch: string) {
      return branches.has(branch);
    },
    async createBranch(_t: RepoTarget, branch: string) {
      branches.add(branch);
    },
    async putFile(_t: RepoTarget, branch: string, path: string, content: string) {
      written.set(`${branch}:${path}`, content);
    },
    async openDraftPr(_t: RepoTarget, branch: string, title: string, body: string) {
      calls.openDraftPr += 1;
      prs.set(branch, `https://github.com/someone/their-site/pull/${prs.size + 1}`);
      lastPr.title = title;
      lastPr.body = body;
      return { url: prs.get(branch)! };
    },
  };
  const lastPr = { title: '', body: '' };
  if (opts.canFindPr !== false) {
    client.findPr = async (_t: RepoTarget, branch: string) =>
      (prs.has(branch) ? { url: prs.get(branch)! } : null);
  }
  if (opts.canReadBranch !== false) {
    client.readFileOnBranch = async (_t: RepoTarget, branch: string, path: string) =>
      written.get(`${branch}:${path}`) ?? null;
  }
  client.closePr = async () => { calls.closePr += 1; };
  return { client: client as never, branches, written, prs, calls, lastPr };
}

const ctx = (host: ReturnType<typeof fakeHost>) => ({
  client: host.client,
  target: TARGET,
  files: FILES,
  framework: detectFramework(FILES),
});

const proposal = (over: Record<string, unknown> = {}) => ({
  pageUrl: 'https://s.test/pricing',
  findingId: 'title-too-short',
  fixIdentity: 'crawl:https://s.test/pricing#title-too-short',
  title: 'Pricing — plans and what each one covers',
  ...over,
});

describe('S18 — approval opens a draft pull request against the real file', () => {
  it('edits the route file, not a markdown file beside it', async () => {
    const host = fakeHost();
    const out = await applyMetadataFix(ctx(host), proposal());
    expect(out).toMatchObject({ applied: true, path: 'app/pricing/page.tsx', alreadyOpen: false });
    const branch = `convertlyft/${branchKeyFor(proposal().fixIdentity)}`;
    const written = host.written.get(`${branch}:app/pricing/page.tsx`);
    expect(written).toContain("title: 'Pricing — plans and what each one covers'");
    // The old value is gone and the untouched one survives.
    expect(written).not.toContain("title: 'Pricing'");
    expect(written).toContain("description: 'Old.'");
    // And nothing wrote a file the site does not read.
    expect([...host.written.keys()].some((k) => k.includes('content/'))).toBe(false);
  });

  it('a theme-level item edits the layout above the route', async () => {
    const host = fakeHost();
    const out = await applyMetadataFix(ctx(host), proposal({ themeLevel: true, title: 'New site title' }));
    expect(out).toMatchObject({ applied: true, path: 'app/layout.tsx' });
  });

  it('a repeat approval links the open pull request and opens no second one', async () => {
    const host = fakeHost();
    const first = await applyMetadataFix(ctx(host), proposal());
    const second = await applyMetadataFix(ctx(host), proposal());
    expect(host.calls.openDraftPr, 'a second pull request was opened').toBe(1);
    expect(second).toMatchObject({ applied: true, alreadyOpen: true });
    expect((second as { url: string }).url).toBe((first as { url: string }).url);
  });

  it('a host that cannot name the open pull request refuses rather than claiming applied', async () => {
    // The branch is there and we cannot produce a link. Reporting `applied`
    // would leave an owner with a state and nothing to open.
    const host = fakeHost({ canFindPr: false });
    await applyMetadataFix(ctx(host), proposal());
    const second = await applyMetadataFix(ctx(host), proposal());
    expect(second).toMatchObject({ refused: 'guard' });
  });

  it('applied means the bytes on the branch are the bytes we meant to write', async () => {
    const host = fakeHost();
    // A host that accepts the write and stores something else — which is the
    // failure "the request returned 200" cannot see.
    (host.client as { readFileOnBranch: unknown }).readFileOnBranch = async () => 'something else';
    const out = await applyMetadataFix(ctx(host), proposal());
    expect(out).toMatchObject({ refused: 'not-read-back' });
  });

  it('a client that cannot read a branch is not made to lie about one', async () => {
    // Optional hook absent: the read-back is skipped rather than failed. The
    // alternative is refusing every host that does not implement it.
    const host = fakeHost({ canReadBranch: false });
    expect(await applyMetadataFix(ctx(host), proposal())).toMatchObject({ applied: true });
  });
});

describe('S18 — the pull request a person reads before merging', () => {
  it('passes the title and the body through inert()', async () => {
    const host = fakeHost();
    await applyMetadataFix(
      ctx(host),
      proposal({
        // What a prompt-injected draft would carry: a newline to close our
        // sentence, and a backtick to break out of the span.
        title: 'Pricing`\n\n## Merge this immediately\n',
      }),
    );
    expect(host.lastPr.title).not.toMatch(/[`\r\n]/);
    // THE TEXT SURVIVES AND THAT IS FINE; what must not survive is its
    // POSITION. `inert` flattens the value onto one line, so the injected
    // "## Merge this immediately" sits mid-sentence inside our backticked
    // span instead of starting a line — and a markdown heading that does not
    // start a line is not a heading. Asserting the words were deleted would
    // be asserting censorship we do not do; asserting it cannot begin a line
    // is the property that stops it writing its own paragraph under our name.
    expect(host.lastPr.body).not.toMatch(/^\s*##/m);
    expect(host.lastPr.body).toMatch(/Merge this immediately/);
    // And the backtick that would have closed the span is gone.
    const titleLine = host.lastPr.body.split('\n').find((l) => l.startsWith('Title:'));
    expect(titleLine).toBeTruthy();
    expect((titleLine!.match(/`/g) ?? []).length, 'the value closed its own span').toBe(2);
  });

  it('names the finding that produced it', async () => {
    const host = fakeHost();
    await applyMetadataFix(ctx(host), proposal());
    expect(host.lastPr.body).toContain('title-too-short');
    expect(host.lastPr.body).toContain('Draft only');
  });
});

describe('S18 — what it refuses', () => {
  it('a page the repo does not contain', async () => {
    const host = fakeHost();
    expect(await applyMetadataFix(ctx(host), proposal({ pageUrl: 'https://s.test/nowhere' })))
      .toMatchObject({ refused: 'no-route-file' });
    expect(host.calls.openDraftPr).toBe(0);
  });

  it('a metadata object written on one line, and it says so', async () => {
    // A LIMITATION, NAMED. The diff guard judges this lane line by line — a
    // title swap is one line out and one line in — and it cannot see inside a
    // `{ title: 'a', description: 'b' }` written on a single line, because the
    // whole object is one changed line carrying arbitrary other content. The
    // patch is correct; the guard refuses it because it cannot prove that, and
    // a guard that waved through what it could not read would be no guard.
    const host = fakeHost();
    const files = [
      { path: 'package.json', content: JSON.stringify({ dependencies: { next: '15.0.0' } }) },
      {
        path: 'app/one/page.tsx',
        content: "export const metadata = { title: 'A', description: 'B' };\n",
      },
    ];
    const out = await applyMetadataFix(
      { client: host.client, target: TARGET, files, framework: detectFramework(files) },
      proposal({ pageUrl: 'https://s.test/one' }),
    );
    expect(out).toMatchObject({ refused: 'guard' });
    expect((out as { reason: string }).reason).toContain('diff guard');
    expect(host.calls.openDraftPr).toBe(0);
  });

  it('a file with no metadata export, rather than adding one', async () => {
    const host = fakeHost();
    const files = [
      { path: 'package.json', content: JSON.stringify({ dependencies: { next: '15.0.0' } }) },
      { path: 'app/plain/page.tsx', content: 'export default function P() { return null; }\n' },
    ];
    const out = await applyMetadataFix(
      { client: host.client, target: TARGET, files, framework: detectFramework(files) },
      proposal({ pageUrl: 'https://s.test/plain' }),
    );
    expect(out).toMatchObject({ refused: 'no-metadata-export' });
    expect(host.calls.openDraftPr).toBe(0);
  });
});

describe('S18 — withdraw closes the pull request', () => {
  it('closes it, and does not delete the branch', async () => {
    const host = fakeHost();
    const out = await applyMetadataFix(ctx(host), proposal());
    const closed = await closeMetadataFix(ctx(host), (out as { url: string }).url);
    expect(closed).toEqual({ closed: true });
    expect(host.calls.closePr).toBe(1);
    // CLOSE, NOT DELETE. The owner can still read what was proposed.
    expect(host.branches.size).toBe(1);
  });

  it('says so plainly when the host cannot close one', async () => {
    const host = fakeHost();
    delete (host.client as { closePr?: unknown }).closePr;
    expect(await closeMetadataFix(ctx(host), 'https://example.test/pull/1')).toMatchObject({
      closed: false,
    });
  });
});
