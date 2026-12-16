import { describe, expect, it } from 'vitest';
import {
  CRAWL_URL_SAMPLE,
  GOOGLEBOT_SMARTPHONE_UA,
  PAGE_MAX_BYTES,
  CSP_SAMPLES,
  ROBOTS_MAX_BYTES,
  siteCrawlPull,
  type CrawlFetch,
} from '../src/site-crawl';

/**
 * CVL-92 / SEO S4 seam 2 — the pull that gives the matcher something to read.
 *
 * The matcher (tools/robots_match.py, seam 1) is deterministic and reads a
 * file. This is the half that touches the network, so it is also the half
 * where the trust boundary is: the address being fetched is owner-typed, and
 * the host doing the fetching holds the estate's database credentials. Every
 * hop is re-judged by lib/ssrf-guard, redirects included — that is the same
 * rule the screenshot cron already follows, not a new one invented here.
 *
 * It never throws. A site that cannot be read produces a document with no
 * `robots` block, which is the matcher's exit-2 "could not measure" path —
 * the report then says so, rather than showing an owner a clean bill of
 * health it never earned.
 */

const NOW = '2026-08-17T03:30:00Z';
const SITE = 'https://shop.example';

interface Reply {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

type Route = Reply | (() => Reply | void);
type Verdict = (url: string) => Promise<{ allow: true } | { allow: false; reason: string }>;

/** A fetch stand-in keyed by URL, recording what it was asked for. */
function fakeFetch(routes: Record<string, Route>): {
  fetch: CrawlFetch;
  calls: Array<{ url: string; ua: string | undefined }>;
} {
  const calls: Array<{ url: string; ua: string | undefined }> = [];
  const fetch: CrawlFetch = async (url, init) => {
    calls.push({ url, ua: init?.headers?.['user-agent'] });
    const raw = routes[url];
    // A route may be a function so a test can throw, or vary its answer per
    // call — which is the only way to stage an edge cache going out of step.
    const reply = typeof raw === 'function' ? raw() : raw;
    if (!reply) return { status: 404, body: '', headers: {} };
    return { status: reply.status ?? 200, body: reply.body ?? '', headers: reply.headers ?? {} };
  };
  return { fetch, calls };
}

const allowAll: Verdict = async () => ({ allow: true });

function pull(
  routes: Record<string, Route>,
  over: { siteUrl?: string | null; verdict?: Verdict } = {},
) {
  const { fetch, calls } = fakeFetch(routes);
  return {
    calls,
    result: siteCrawlPull('siteUrl' in over ? (over.siteUrl as string | null) : SITE, {
      fetch,
      verdict: over.verdict ?? allowAll,
      now: () => NOW,
    }),
  };
}

describe('the crawler identity', () => {
  it('fetches as Googlebot Smartphone, because mobile-first is the index', () => {
    expect(GOOGLEBOT_SMARTPHONE_UA).toContain('Googlebot/2.1');
    expect(GOOGLEBOT_SMARTPHONE_UA).toContain('Mobile');
    expect(GOOGLEBOT_SMARTPHONE_UA).toContain('Android');
  });

  it('sends that user-agent on every request it makes', async () => {
    const { calls, result } = pull({
      [`${SITE}/robots.txt`]: { body: 'User-agent: *\nAllow: /\nSitemap: https://shop.example/sitemap.xml' },
      [`${SITE}/sitemap.xml`]: { body: '<urlset><url><loc>https://shop.example/p/1</loc></url></urlset>' },
    });
    await result;
    // robots.txt, the sitemap, and since seam 5 the two sampled pages.
    expect(calls.map((c) => c.url)).toEqual([
      `${SITE}/robots.txt`,
      `${SITE}/sitemap.xml`,
      `${SITE}/`,
      `${SITE}/p/1`,
    ]);
    expect(calls.every((c) => c.ua === GOOGLEBOT_SMARTPHONE_UA)).toBe(true);
  });
});

describe('the robots document', () => {
  it('carries the status, the body and a measured provenance', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { status: 200, body: 'User-agent: *\nAllow: /' } });
    const doc = await result;
    expect(doc.meta).toEqual({ pulled_at: NOW, evidence: 'measured', site_url: SITE });
    expect(doc.robots).toMatchObject({ status: 200, body: 'User-agent: *\nAllow: /', truncated: false });
    expect(doc.unreachable).toBeUndefined();
  });

  it('keeps a 404 — an absent robots.txt is a fact, not a failure', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { status: 404, body: 'Not found' } });
    const doc = await result;
    expect(doc.robots).toMatchObject({ status: 404 });
    expect(doc.unreachable).toBeUndefined();
  });

  it('truncates at the 500 KiB Google reads, and says it did', async () => {
    const body = 'User-agent: *\n' + '#'.repeat(ROBOTS_MAX_BYTES + 500);
    const { result } = pull({ [`${SITE}/robots.txt`]: { body } });
    const doc = await result;
    expect(doc.robots!.truncated).toBe(true);
    expect(Buffer.byteLength(doc.robots!.body, 'utf8')).toBeLessThanOrEqual(ROBOTS_MAX_BYTES);
  });

  it('cuts on a line boundary — half a rule is not a rule', async () => {
    const lines = 'Disallow: /a\n'.repeat(Math.ceil(ROBOTS_MAX_BYTES / 13) + 100);
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: lines } });
    const doc = await result;
    expect(doc.robots!.truncated).toBe(true);
    expect(doc.robots!.body.endsWith('\n')).toBe(true);
    // Every surviving line is whole; none is a fragment the matcher would
    // read as a live rule against a path nobody wrote.
    for (const line of doc.robots!.body.split('\n').filter(Boolean)) {
      expect(line).toBe('Disallow: /a');
    }
  });

  it('never hands the matcher more bytes than the ceiling, even multi-byte', async () => {
    // `subarray(...).toString('utf8')` on a character boundary yields U+FFFD,
    // which re-encodes LONGER than the slice — 512002 bytes for a 512000-byte
    // cut. The python side then re-truncated to a different place, so the two
    // halves disagreed about what Google reads.
    const body = 'User-agent: *\n' + 'é'.repeat(ROBOTS_MAX_BYTES);
    const { result } = pull({ [`${SITE}/robots.txt`]: { body } });
    const doc = await result;
    expect(Buffer.byteLength(doc.robots!.body, 'utf8')).toBeLessThanOrEqual(ROBOTS_MAX_BYTES);
  });

  it('does not claim truncation for a file that fits', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: 'User-agent: *\nAllow: /' } });
    expect((await result).robots!.truncated).toBe(false);
  });
});

describe('the URL sample the matcher resolves', () => {
  it('always includes the site root first', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: 'User-agent: *\nAllow: /' } });
    expect((await result).urls[0]).toBe(`${SITE}/`);
  });

  it('takes the rest from the sitemap robots.txt points at', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'User-agent: *\nAllow: /\nSitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: {
        body: '<urlset><url><loc>https://shop.example/a</loc></url><url><loc>https://shop.example/b</loc></url></urlset>',
      },
    });
    expect((await result).urls).toEqual([`${SITE}/`, `${SITE}/a`, `${SITE}/b`]);
  });

  it('caps the sample at 20 URLs — the size the GSC check is validated on', async () => {
    const locs = Array.from({ length: 60 }, (_, i) => `<url><loc>https://shop.example/p/${i}</loc></url>`);
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: { body: `<urlset>${locs.join('')}</urlset>` },
    });
    expect((await result).urls).toHaveLength(CRAWL_URL_SAMPLE);
  });

  it('drops cross-origin URLs a sitemap claims', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: {
        body: '<urlset><url><loc>https://evil.example/x</loc></url><url><loc>https://shop.example/ok</loc></url></urlset>',
      },
    });
    expect((await result).urls).toEqual([`${SITE}/`, `${SITE}/ok`]);
  });

  it('follows a sitemap index one level down', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/index.xml' },
      [`${SITE}/index.xml`]: {
        body: '<sitemapindex><sitemap><loc>https://shop.example/sm-1.xml</loc></sitemap></sitemapindex>',
      },
      [`${SITE}/sm-1.xml`]: { body: '<urlset><url><loc>https://shop.example/deep</loc></url></urlset>' },
    });
    expect((await result).urls).toEqual([`${SITE}/`, `${SITE}/deep`]);
  });

  it('refuses a sitemap URL that is not same-origin', async () => {
    const { calls, result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://cdn.other.example/sm.xml' },
    });
    expect((await result).urls).toEqual([`${SITE}/`]);
    // The cross-origin sitemap is never fetched. The root is, because seam 5
    // fetches the sample — that is the whole list, and it holds no CDN host.
    expect(calls.map((c) => c.url)).toEqual([`${SITE}/robots.txt`, `${SITE}/`]);
  });

  it('survives a sitemap that does not parse', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: { body: 'not xml at all <<<' },
    });
    expect((await result).urls).toEqual([`${SITE}/`]);
  });
});

describe('redirects are hops, and every hop is judged', () => {
  it('follows a redirect and reports the final status', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { status: 301, headers: { location: 'https://www.shop.example/robots.txt' } },
      'https://www.shop.example/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /x' },
    });
    const doc = await result;
    expect(doc.robots).toMatchObject({ status: 200, body: 'User-agent: *\nDisallow: /x' });
  });

  it('re-judges the redirect target and refuses a private address', async () => {
    const verdict = async (url: string) =>
      url.includes('169.254.169.254')
        ? ({ allow: false, reason: 'link-local' } as const)
        : ({ allow: true } as const);
    const { result } = pull(
      {
        [`${SITE}/robots.txt`]: { status: 302, headers: { location: 'http://169.254.169.254/robots.txt' } },
        'http://169.254.169.254/robots.txt': { status: 200, body: 'secrets' },
      },
      { verdict },
    );
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('link-local');
  });

  it('stops after 5 hops rather than chasing a loop forever', async () => {
    const routes: Record<string, Reply> = {};
    for (let i = 0; i < 12; i++) {
      routes[`${SITE}/r${i}`] = { status: 301, headers: { location: `${SITE}/r${i + 1}` } };
    }
    routes[`${SITE}/robots.txt`] = { status: 301, headers: { location: `${SITE}/r0` } };
    const { calls, result } = pull(routes);
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('redirect');
    expect(calls.length).toBeLessThanOrEqual(6);
  });
});

describe('what it does instead of throwing', () => {
  it('reports a workspace with no site address', async () => {
    const { calls, result } = pull({}, { siteUrl: null });
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.meta.site_url).toBeNull();
    expect(doc.unreachable).toContain('site address');
    expect(calls).toHaveLength(0);
  });

  it('reports a blocked address without fetching it', async () => {
    const { calls, result } = pull({}, { verdict: async () => ({ allow: false, reason: 'loopback' }) });
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('loopback');
    expect(calls).toHaveLength(0);
  });

  it('reports a site address that is not a URL, instead of throwing', async () => {
    // normalizeSiteUrl guards the API write path, but seed.ts and migration
    // 0022 also write this column. The doc comment says "it never throws", and
    // an exception here escapes into the worker and kills the whole run.
    for (const bad of ['example.com', '//shop.example', 'https://', '   ']) {
      const { calls, result } = pull({}, { siteUrl: bad });
      const doc = await result;
      expect(doc.robots).toBeUndefined();
      expect(doc.unreachable).toContain('not a URL');
      expect(calls).toHaveLength(0);
    }
  });

  it('refuses a 3xx that carries no Location rather than parsing its body', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { status: 301, body: '<html>Disallow: /</html>' },
    });
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('301');
  });

  it('reports a transport failure as unreachable rather than propagating it', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('ECONNREFUSED');
  });

  it('still returns a usable sample when only the sitemap fetch fails', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: () => {
        throw new Error('timeout');
      },
    });
    const doc = await result;
    expect(doc.robots).toBeDefined();
    expect(doc.urls).toEqual([`${SITE}/`]);
    expect(doc.unreachable).toBeUndefined();
  });
});

/**
 * CVL-92 / SEO S4 seam 5 — the pages themselves.
 *
 * Seams 3 and 4 built page_audit.py and hreflang_graph.py, and both read a
 * `pages` array this pull did not produce. A check with no input is an orphan
 * layer whatever its own tests say, so this is the half that makes them
 * answer for a real tenant: the sampled URLs are fetched, and what came back
 * is written down.
 *
 * The recording is deliberately raw. `bytes` is the true length of the
 * document even when the stored `html` is capped, because BYT-01's thresholds
 * are about what Google was served, not about what we chose to keep.
 */
describe('the pages the per-page checks read', () => {
  const sitemap = '<urlset><loc>https://shop.example/a</loc></urlset>';
  const withSitemap = {
    [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
    [`${SITE}/sm.xml`]: { body: sitemap },
  };

  it('fetches every sampled URL and records what came back', async () => {
    const { result } = pull({
      ...withSitemap,
      [`${SITE}/`]: { body: '<html><title>root</title></html>', headers: { 'x-robots-tag': 'all' } },
      [`${SITE}/a`]: { status: 404, body: 'gone' },
    });
    const doc = await result;
    expect(doc.pages?.map((p) => p.url)).toEqual([`${SITE}/`, `${SITE}/a`]);
    expect(doc.pages?.[0]).toMatchObject({
      status: 200,
      hops: 0,
      bytes: 32,
      headers: { 'x-robots-tag': 'all' },
    });
    expect(doc.pages?.[0]!.html).toContain('<title>root</title>');
    expect(doc.pages?.[1]).toMatchObject({ status: 404 });
  });

  it('counts the redirect hops, because RDR-01 is a number and not a guess', async () => {
    const { result } = pull({
      ...withSitemap,
      [`${SITE}/`]: { body: 'root' },
      [`${SITE}/a`]: { status: 301, body: '', headers: { location: `${SITE}/b` } },
      [`${SITE}/b`]: { status: 302, body: '', headers: { location: `${SITE}/c` } },
      [`${SITE}/c`]: { body: 'landed' },
    });
    const doc = await result;
    const page = doc.pages?.find((p) => p.url === `${SITE}/a`);
    expect(page).toMatchObject({ status: 200, hops: 2 });
    expect(page!.html).toBe('landed');
  });

  it('records the true byte length even when the stored html is capped', async () => {
    const huge = `<html><title>t</title>${'x'.repeat(PAGE_MAX_BYTES)}</html>`;
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: huge } });
    const page = (await result).pages?.[0];
    expect(page!.bytes).toBe(Buffer.byteLength(huge, 'utf8'));
    expect(page!.truncated).toBe(true);
    expect(Buffer.byteLength(page!.html, 'utf8')).toBeLessThanOrEqual(PAGE_MAX_BYTES);
  });

  it('does not claim truncation for a page that fits', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: 'small' } });
    expect((await result).pages?.[0]!.truncated).toBeUndefined();
  });

  it('records a page it could not read as unreachable, never as a 200', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: () => {
        throw new Error('ECONNRESET');
      },
    });
    const page = (await result).pages?.[0];
    expect(page).toMatchObject({ status: 0, url: `${SITE}/` });
    expect(page!.unreachable).toContain('ECONNRESET');
    expect(page!.html).toBe('');
  });

  it('judges every page address through the guard, same as every other hop', async () => {
    const seen: string[] = [];
    const { result, calls } = pull(
      { ...withSitemap, [`${SITE}/`]: { body: 'root' }, [`${SITE}/a`]: { body: 'a' } },
      {
        verdict: async (url) => {
          seen.push(url);
          return url === `${SITE}/a` ? { allow: false, reason: 'blocked address' } : { allow: true };
        },
      },
    );
    const doc = await result;
    expect(seen).toContain(`${SITE}/a`);
    expect(calls.some((c) => c.url === `${SITE}/a`)).toBe(false);
    expect(doc.pages?.find((p) => p.url === `${SITE}/a`)!.unreachable).toContain('blocked address');
  });

  it('fetches the pages as Googlebot Smartphone too — mobile-first is the index', async () => {
    const { result, calls } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: 'root' },
    });
    await result;
    expect(calls.every((c) => c.ua === GOOGLEBOT_SMARTPHONE_UA)).toBe(true);
  });

  it('omits pages entirely when the site could not be reached', async () => {
    // An empty array would run the per-page checks over nothing and produce a
    // clean bill of health. Absent is the could-not-measure path.
    const { result } = pull({}, { siteUrl: null });
    expect((await result).pages).toBeUndefined();
  });
});

/**
 * CVL-92 / SEO S4 seam 6 — the CSP facts the audit decides from.
 *
 * Two things are recorded here and neither is a verdict. Enforced and
 * Report-Only are kept apart because Report-Only blocks nothing and calling it
 * a block is the false positive this ticket exists to refuse. And the root is
 * re-read only when it carries a policy at all — a nonce that has fallen out
 * of step with an edge cache is intermittent, so one reading can miss it,
 * while a site with no CSP has nothing to sample.
 */
describe('the content-security policy, as read rather than judged', () => {
  const POLICY = "script-src 'nonce-abc'; connect-src 'self'";

  it('does not sample a site that has no policy at all', async () => {
    const { result, calls } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: 'x' } });
    expect((await result).csp_samples).toBeUndefined();
    expect(calls.filter((c) => c.url === `${SITE}/`)).toHaveLength(1);
  });

  it('reads the root five times when it does carry one', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: '<script nonce="abc"></script>', headers: { 'content-security-policy': POLICY } },
    });
    const samples = (await result).csp_samples;
    expect(samples).toHaveLength(CSP_SAMPLES);
    expect(samples![0]).toMatchObject({ csp: POLICY, report_only: null, nonces: ['abc'] });
  });

  it('keeps Report-Only apart from enforced — it blocks nothing', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: 'x', headers: { 'content-security-policy-report-only': POLICY } },
    });
    const first = (await result).csp_samples![0]!;
    expect(first.csp).toBeNull();
    expect(first.report_only).toBe(POLICY);
  });

  it('reads a policy set in a meta tag, which is where a static host puts it', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: {
        body: `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`,
      },
    });
    expect((await result).csp_samples![0]!.csp).toBe(POLICY);
  });

  it('records each reading separately, so a nonce out of step is visible', async () => {
    let call = 0;
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: () => ({
        // The header mints a fresh nonce; the cached HTML keeps the old one.
        body: '<script nonce="abc"></script>',
        headers: { 'content-security-policy': `script-src 'nonce-n${call++}'` },
      }),
    });
    const samples = (await result).csp_samples!;
    expect(samples.map((s) => s.csp)).toHaveLength(CSP_SAMPLES);
    expect(new Set(samples.map((s) => s.csp)).size).toBe(CSP_SAMPLES);
    expect(samples.every((s) => s.nonces.includes('abc'))).toBe(true);
  });
});

describe('the pixel, and whether the page lets it report', () => {
  const PIXEL = '<script src="https://cvl.example/tracker.js" data-workspace-key="k"></script>';

  it('says nothing about a beacon on a page carrying no pixel', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: 'x' } });
    expect((await result).pages?.[0]!.beacon).toBeUndefined();
  });

  it('reads the ingest origin off the script that loaded it', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: PIXEL } });
    expect((await result).pages?.[0]!.beacon).toEqual({ origin: 'https://cvl.example', allowed: true });
  });

  it('honours data-endpoint, because the tracker does', async () => {
    const tag = '<script src="https://cvl.example/tracker.js" data-workspace-key="k" ' +
      'data-endpoint="https://ingest.other.example/api/ingest"></script>';
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: tag } });
    expect((await result).pages?.[0]!.beacon!.origin).toBe('https://ingest.other.example');
  });

  it("marks the beacon blocked when a bare 'self' policy is enforced", async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: PIXEL, headers: { 'content-security-policy': "default-src 'self'" } },
    });
    expect((await result).pages?.[0]!.beacon).toEqual({ origin: 'https://cvl.example', allowed: false });
  });

  it('does not read Report-Only as a block, because it is not one', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: {
        body: PIXEL,
        headers: { 'content-security-policy-report-only': "default-src 'self'" },
      },
    });
    expect((await result).pages?.[0]!.beacon!.allowed).toBe(true);
  });
});

/**
 * CVL-92 / SEO S4 - the critic round.
 *
 * Each case below is one a critic ran and found wrong. The redirect ceiling is
 * the sharpest: RDR-01's own thresholds are "> 5 High" and ">= 10 Critical",
 * and the crawler gave up at 5 - so two of the five hard numbers the ticket
 * names could never be emitted, and the worst chains on a site were silently
 * downgraded to a "could not be fetched" line.
 */
describe('the redirect ceiling is different for a page than for robots.txt', () => {
  const chain = (from: number, to: number) => {
    const routes: Record<string, { status?: number; body?: string; headers?: Record<string, string> }> = {};
    for (let i = from; i < to; i++) {
      routes[`${SITE}/h${i}`] = { status: 301, body: '', headers: { location: `${SITE}/h${i + 1}` } };
    }
    return routes;
  };

  it('follows a seven-hop page chain, so RDR-01 High is reachable at all', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: { body: '<urlset><loc>https://shop.example/h0</loc></urlset>' },
      [`${SITE}/`]: { body: 'root' },
      ...chain(0, 7),
      [`${SITE}/h7`]: { body: 'landed' },
    });
    const page = (await result).pages?.find((p) => p.url === `${SITE}/h0`);
    expect(page).toMatchObject({ status: 200, hops: 7 });
  });

  it('still gives up on a robots.txt after five, which is its own limit', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { status: 301, body: '', headers: { location: `${SITE}/h0` } },
      ...chain(0, 9),
      [`${SITE}/h9`]: { body: 'User-agent: *' },
    });
    const doc = await result;
    expect(doc.robots).toBeUndefined();
    expect(doc.unreachable).toContain('5 redirects');
  });
});

describe('a first-party pixel is not a cross-origin beacon', () => {
  it("does not call a same-origin endpoint blocked under connect-src 'self'", async () => {
    // data-endpoint="/api/ingest" is a supported install. Handing it to a
    // cross-origin matcher reported a correct, hardened site as broken.
    const tag = '<script src="/tracker.js" data-workspace-key="k" data-endpoint="/api/ingest"></script>';
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: tag, headers: { 'content-security-policy': "connect-src 'self'" } },
    });
    expect((await result).pages?.[0]!.beacon).toEqual({ origin: SITE, allowed: true });
  });

  it('still marks a third-party beacon blocked under the same policy', async () => {
    const tag = '<script src="https://cvl.example/tracker.js" data-workspace-key="k"></script>';
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: tag, headers: { 'content-security-policy': "connect-src 'self'" } },
    });
    expect((await result).pages?.[0]!.beacon!.allowed).toBe(false);
  });
});

describe('the sample says how big it is and where it came from', () => {
  it('reports root-only when the site declares no same-origin sitemap', async () => {
    const { result } = pull({ [`${SITE}/robots.txt`]: { body: '' }, [`${SITE}/`]: { body: 'x' } });
    expect((await result).sample).toEqual({ size: 1, source: 'root only' });
  });

  it('reports the sitemap when there is one', async () => {
    const { result } = pull({
      [`${SITE}/robots.txt`]: { body: 'Sitemap: https://shop.example/sm.xml' },
      [`${SITE}/sm.xml`]: { body: '<urlset><loc>https://shop.example/a</loc></urlset>' },
      [`${SITE}/`]: { body: 'x' },
      [`${SITE}/a`]: { body: 'y' },
    });
    expect((await result).sample).toEqual({ size: 2, source: 'sitemap' });
  });
});

describe('a same-origin beacon is still judged against the policy', () => {
  const firstParty =
    '<script src="/tracker.js" data-workspace-key="k" data-endpoint="/api/ingest"></script>';
  const withPolicy = (csp: string) =>
    pull({
      [`${SITE}/robots.txt`]: { body: '' },
      [`${SITE}/`]: { body: firstParty, headers: { 'content-security-policy': csp } },
    }).result;

  it("reports a first-party beacon BLOCKED under connect-src 'none'", async () => {
    // Short-circuiting same-origin to `allowed: true` was a false negative on
    // the check whose whole job is "can the pixel report at all".
    expect((await withPolicy("connect-src 'none'")).pages?.[0]!.beacon!.allowed).toBe(false);
  });

  it('reports it blocked under a host list that omits the page itself', async () => {
    expect((await withPolicy('connect-src https://other.example')).pages?.[0]!.beacon!.allowed).toBe(false);
  });

  it("still allows it under connect-src 'self'", async () => {
    expect((await withPolicy("connect-src 'self'")).pages?.[0]!.beacon!.allowed).toBe(true);
  });

  it('still allows it under a policy that names the page origin', async () => {
    expect((await withPolicy(`connect-src ${SITE}`)).pages?.[0]!.beacon!.allowed).toBe(true);
  });
});
