/**
 * Search Console, persisted — metrics-layer S1 (the GSC part), shipped ahead of
 * the rest because it is the one input that cannot be recovered later: Google
 * keeps sixteen months, so every day it is not stored, the oldest day is gone.
 *
 * The seam is `captureGsc(db, transportFor, opts)`: it reads the connected
 * properties from `connections`, asks Google through whatever transport it is
 * handed, and writes `gsc_page_day` plus a coverage row per property and search
 * type. The transport here is a fake that answers like the searchAnalytics API;
 * the database is the real migrations on pglite.
 *
 * COVERAGE IS THE POINT. Google omits a page with no impressions, so a missing
 * row only means "zero" for a day we actually asked about. `gsc_capture_coverage`
 * records which days were asked — null is not zero, on this side too.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '@convertlyft/db';
import type { PgDriver } from '../../db/src/driver';
import type { GoogleApiRequest, GoogleTransport } from '../src/google-transport';
import { createHash } from 'node:crypto';
import { captureGsc, captureRunFailed, failureDetail } from '../src/gsc-capture';
import { GSC_REFUSED_ERROR } from '../../db/src/gsc-refused.mjs';

let db: ConvertlyftDb;
let driver: PgDriver;
let workspaceId: string;

const SITE = 'sc-domain:example.com';

interface Asked {
  workspaceId: string;
  accountId: string;
  searchType: string;
  startDate: string;
  endDate: string;
  startRow: number;
}

/** A searchAnalytics fake: one row per page per day in the window, paged. */
function fakeGoogle(opts: {
  pages?: string[];
  refuse?: Set<string>;
  asked: Asked[];
}): (ws: string, acct: string) => GoogleTransport {
  const pages = opts.pages ?? ['https://example.com/', 'https://example.com/a'];
  return (ws, acct) => ({
    async send<T>(req: GoogleApiRequest): Promise<T> {
      const body = req.data as {
        startDate: string; endDate: string; searchType: string;
        startRow?: number; rowLimit: number; dimensions: string[];
      };
      opts.asked.push({
        workspaceId: ws, accountId: acct, searchType: body.searchType,
        startDate: body.startDate, endDate: body.endDate, startRow: body.startRow ?? 0,
      });
      if (opts.refuse?.has(body.searchType)) {
        throw new Error('Pipedream proxy responded 400 (INVALID_ARGUMENT)');
      }
      const all: Array<{ keys: string[]; clicks: number; impressions: number; ctr: number; position: number }> = [];
      for (let d = new Date(`${body.startDate}T00:00:00Z`); d <= new Date(`${body.endDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const day = d.toISOString().slice(0, 10);
        for (const page of pages) all.push({ keys: [day, page], clicks: 1, impressions: 10, ctr: 0.1, position: 4.5 });
      }
      const start = body.startRow ?? 0;
      return { rows: all.slice(start, start + body.rowLimit) } as T;
    },
  });
}

async function connect(ws: string, env: 'production' | 'development', over: Record<string, unknown> = {}) {
  const row = {
    provider: 'google_search_console', status: 'connected', asset_ref: SITE,
    pipedream_account_id: 'apn_1', ...over,
  };
  await driver.exec(
    `insert into connections (workspace_id, provider, environment, status, asset_ref, pipedream_account_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [ws, row.provider, env, row.status, row.asset_ref, row.pipedream_account_id],
  );
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await driver.exec('delete from connections');
  workspaceId = (await db.createWorkspace(`gsc-${Math.random()}`)).workspace_id;
});

describe('captureGsc — first run backfills sixteen months', () => {
  it('asks from sixteen months back to four days ago (GSC days, final data only), for every search type', async () => {
    await connect(workspaceId, 'production');
    const asked: Asked[] = [];
    await captureGsc(driver, fakeGoogle({ asked }), {
      environment: 'production', today: '2026-09-29', sha: 'abc123', chunkDays: 400,
    });
    const web = asked.filter((a) => a.searchType === 'web' && a.workspaceId === workspaceId);
    expect(web[0]?.startDate).toBe('2025-05-29');
    expect(web.at(-1)!.endDate).toBe('2026-09-25');
    expect(new Set(asked.map((a) => a.searchType))).toEqual(
      new Set(['web', 'image', 'video', 'news', 'discover', 'googleNews']),
    );
    expect(new Set(asked.map((a) => a.accountId))).toEqual(new Set(['apn_1']));
  });

  it('stores one row per page per day per search type, on the Los Angeles clock, stamped with the code that wrote it', async () => {
    await connect(workspaceId, 'production');
    await captureGsc(driver, fakeGoogle({ asked: [] }), {
      environment: 'production', today: '2026-09-29', sha: 'abc123', types: ['web'],
    });
    const rows = await driver.query<{ n: number; tz: string; sha: string; first: string; last: string }>(
      `select count(*)::int as n, min(tz_basis) as tz, min(fetched_by_sha) as sha,
              min(day)::text as first, max(day)::text as last
         from gsc_page_day where workspace_id = $1 and search_type = 'web'`,
      [workspaceId],
    );
    // 2025-05-29 .. 2026-09-25 inclusive is 485 days, times two pages.
    expect(rows[0]).toEqual({ n: 970, tz: 'America/Los_Angeles', sha: 'abc123', first: '2025-05-29', last: '2026-09-25' });
  });

  it('records which days were asked, so a missing row reads as zero only inside them', async () => {
    await connect(workspaceId, 'production');
    await captureGsc(driver, fakeGoogle({ asked: [], pages: [] }), {
      environment: 'production', today: '2026-09-29', sha: 'abc123', types: ['news'],
    });
    const cov = await driver.query<{ from: string; through: string; err: string | null }>(
      `select covered_from::text as from, covered_through::text as through, last_error as err
         from gsc_capture_coverage where workspace_id = $1 and search_type = 'news'`,
      [workspaceId],
    );
    expect(cov).toEqual([{ from: '2025-05-29', through: '2026-09-25', err: null }]);
  });
});

describe('captureGsc — paging, idempotence, incremental runs', () => {
  it('pages past the row limit instead of truncating', async () => {
    await connect(workspaceId, 'production');
    const asked: Asked[] = [];
    await captureGsc(driver, fakeGoogle({ asked }), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['web'], pageSize: 100, chunkDays: 400,
    });
    expect(asked.some((a) => a.startRow === 100)).toBe(true);
    const n = await driver.query<{ n: number }>(`select count(*)::int as n from gsc_page_day where workspace_id = $1`, [workspaceId]);
    expect(n[0]?.n).toBe(970);
  });

  it('a second run for the same days writes no duplicates', async () => {
    await connect(workspaceId, 'production');
    const opts = { environment: 'production' as const, today: '2026-09-29', sha: 's', types: ['web'] };
    await captureGsc(driver, fakeGoogle({ asked: [] }), opts);
    await captureGsc(driver, fakeGoogle({ asked: [] }), opts);
    const n = await driver.query<{ n: number }>(`select count(*)::int as n from gsc_page_day where workspace_id = $1`, [workspaceId]);
    expect(n[0]?.n).toBe(970);
  });

  it('the next day asks only from a week before what it already holds', async () => {
    await connect(workspaceId, 'production');
    await captureGsc(driver, fakeGoogle({ asked: [] }), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] });
    const asked: Asked[] = [];
    await captureGsc(driver, fakeGoogle({ asked }), { environment: 'production', today: '2026-09-30', sha: 's', types: ['web'] });
    expect(asked.map((a) => [a.startDate, a.endDate])).toEqual([['2026-09-19', '2026-09-26']]);
  });
});

describe('captureGsc — what it refuses to do', () => {
  it('a search type Google refuses is recorded and does not stop the others', async () => {
    await connect(workspaceId, 'production');
    const result = await captureGsc(driver, fakeGoogle({ asked: [], refuse: new Set(['discover']) }), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['discover', 'web'],
    });
    const cov = await driver.query<{ t: string; through: string | null; err: string | null }>(
      `select search_type as t, covered_through::text as through, last_error as err
         from gsc_capture_coverage where workspace_id = $1 order by search_type`,
      [workspaceId],
    );
    expect(cov).toEqual([
      { t: 'discover', through: null, err: 'Pipedream proxy responded 400 (INVALID_ARGUMENT)' },
      { t: 'web', through: '2026-09-25', err: null },
    ]);
    expect(result.failed).toBe(1);
  });

  // CVL-1013 (CVA-254, 25 Nov: two runs failed with 7 failed requests each and the log named nothing; the reason sat in
  // coverage only): each failure is named in the run, the property masked as Q63 masked it (md5, 8 characters).
  it('CVL-1013: each failure is named: workspace and property masked to 8 (the property by its md5), the search type, the error kind; never the address', async () => {
    await connect(workspaceId, 'production');
    const result = await captureGsc(driver, fakeGoogle({ asked: [], refuse: new Set(['discover', 'image']) }), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['discover', 'image', 'web'],
    });
    const who = `${workspaceId.slice(0, 8)} ${createHash('md5').update(SITE).digest('hex').slice(0, 8)}`;
    expect(result.failures).toEqual([
      { property: who, type: 'discover', kind: '400 INVALID_ARGUMENT' },
      { property: who, type: 'image', kind: '400 INVALID_ARGUMENT' },
    ]);
    expect(JSON.stringify(result.failures)).not.toMatch(/example/);
  });

  it('CVL-1013: what the upstream said is kept, masked: the property as sent is <site as sent>, any other address <another address>', async () => {
    await connect(workspaceId, 'production');
    const who = `${workspaceId.slice(0, 8)} ${createHash('md5').update(SITE).digest('hex').slice(0, 8)}`;
    const refusing = (site: string) => () => ({
      async send<T>(): Promise<T> {
        throw Object.assign(new Error('Pipedream proxy responded 403'), {
          upstream: `User does not have sufficient permission for site '${site}'. See also: https://support.google.com/webmasters/answer/2451999.`,
        });
      },
    });
    const run = async (site: string) => (await captureGsc(driver, refusing(site), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] })).failures;
    expect(await run(SITE)).toEqual([{ property: who, type: 'web', kind: `403 — "User does not have sufficient permission for site '<site as sent>'. See also: <another address>."` }]);
    // A site Google names differently from what was sent shows its form, never an address: a cut one stays as cut.
    expect(await run('https:')).toEqual([{ property: who, type: 'web', kind: `403 — "User does not have sufficient permission for site 'https:'. See also: <another address>."` }]);
    expect(await run('sc-domain:other.example')).toEqual([{ property: who, type: 'web', kind: `403 — "User does not have sufficient permission for site '<another address>'. See also: <another address>."` }]);
  });

  it('CVL-1013: an upstream text is cut to 160 characters after masking, and an email or a long token in it is masked', async () => {
    await connect(workspaceId, 'production');
    const said = `owner someone@shop.example token ${'A'.repeat(30)} ${'word '.repeat(60)}`;
    const t = () => ({ async send<T>(): Promise<T> { throw Object.assign(new Error('Pipedream proxy responded 403'), { upstream: said }); } });
    const [f] = (await captureGsc(driver, t, { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] })).failures;
    expect(f!.kind).toBe(`403 — "${`owner <email> token <token> ${'word '.repeat(60)}`.slice(0, 160)}"`);
  });

  it('CVL-1013: a bare host in the upstream text is masked too', async () => {
    await connect(workspaceId, 'production');
    const t = () => ({ async send<T>(): Promise<T> { throw Object.assign(new Error('Pipedream proxy responded 403'), { upstream: 'requests to shop.example are not allowed' }); } });
    const [f] = (await captureGsc(driver, t, { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] })).failures;
    expect(f!.kind).toBe('403 — "requests to <another address> are not allowed"');
  });

  it('CVL-1013: an address given as numbers (IPv4 or IPv6) in the upstream text is masked; a clock time is not', async () => {
    await connect(workspaceId, 'production');
    const said = 'connect ECONNREFUSED 203.0.113.7:443, then 2001:db8::1 and ::1 at 10:31:05Z';
    const t = () => ({ async send<T>(): Promise<T> { throw Object.assign(new Error('Pipedream proxy responded 502'), { upstream: said }); } });
    const [f] = (await captureGsc(driver, t, { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] })).failures;
    expect(f!.kind).toBe('502 — "connect ECONNREFUSED <ip>:443, then <ip> and <ip> at 10:31:05Z"');
  });

  it('CVL-1013: an error that is not the proxy\'s answer is named by its name and its cause\'s code, never its text', async () => {
    await connect(workspaceId, 'production');
    const throwing = (e: unknown) => () => ({ async send<T>(): Promise<T> { throw e; } });
    const run = async (e: unknown) => (await captureGsc(driver, throwing(e), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] })).failures[0]!.kind;
    expect(await run(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read'), { code: 'ECONNRESET' }) }))).toBe('TypeError ECONNRESET');
    expect(await run(Object.assign(new Error('timed out at https://shop.example/x'), { name: 'TimeoutError' }))).toBe('TimeoutError');
    expect(await run(Object.assign(new Error('x'), { name: 'Bad https://shop.example/a', cause: { code: 'not a code' } }))).toBe('?');
  });

  it('CVL-1013: a clean run names no failure', async () => {
    await connect(workspaceId, 'production');
    const result = await captureGsc(driver, fakeGoogle({ asked: [] }), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] });
    expect(result).toMatchObject({ failed: 0, failures: [] });
  });

  it('captures only connected Search Console properties in its own environment', async () => {
    await connect(workspaceId, 'production');
    const other = (await db.createWorkspace(`other-${Math.random()}`)).workspace_id;
    await connect(other, 'development');
    const third = (await db.createWorkspace(`third-${Math.random()}`)).workspace_id;
    await connect(third, 'production', { status: 'needs_reauth' });
    const fourth = (await db.createWorkspace(`fourth-${Math.random()}`)).workspace_id;
    await connect(fourth, 'production', { asset_ref: null });
    const asked: Asked[] = [];
    await captureGsc(driver, fakeGoogle({ asked }), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] });
    expect(new Set(asked.map((a) => a.workspaceId))).toEqual(new Set([workspaceId]));
  });
});

describe('CVL-1013: failureDetail, what the run record says', () => {
  it('nothing failed: no detail', () => {
    expect(failureDetail([])).toBeNull();
  });

  it('the count, then each property and kind once, with its search types in the order they failed', () => {
    expect(failureDetail([
      { property: 'aaaaaaaa bbbbbbbb', type: 'web', kind: '403' },
      { property: 'aaaaaaaa cccccccc', type: 'web', kind: '400 INVALID_ARGUMENT' },
      { property: 'aaaaaaaa bbbbbbbb', type: 'image', kind: '403' },
      { property: 'aaaaaaaa bbbbbbbb', type: 'fresh', kind: '503' },
    ])).toBe('4 failed: aaaaaaaa bbbbbbbb web, image: 403; aaaaaaaa cccccccc web: 400 INVALID_ARGUMENT; aaaaaaaa bbbbbbbb fresh: 503');
  });

  it('at most 20 groups named, the rest counted', () => {
    const f = Array.from({ length: 25 }, (_, i) => ({ property: `w p${i}`, type: 'web', kind: '403' }));
    expect(failureDetail(f)).toBe(`25 failed: ${f.slice(0, 20).map((x) => `${x.property} web: 403`).join('; ')}; and 5 more`);
  });
});

// CVL-1019 (Q76, owner 26 Nov): Google refusing the connected account on one property (403, "User does not have sufficient
// permission for site …") is the customer's to fix, not our run failing: counted as refused, recorded in coverage as a
// fixed text the room and the MCP read, still named in the detail; the run fails only when every property it tried was
// refused and it tried at least two (that points at our side).
describe('CVL-1019: a property Google refuses for permission', () => {
  const words = (site: string) => `User does not have sufficient permission for site '${site}'. See also: https://support.google.com/webmasters/answer/2451999.`;
  const throwing = (message: string, upstream?: string, only?: string) => (ws: string, acct: string) => {
    const fine = fakeGoogle({ asked: [] })(ws, acct);
    return {
      async send<T>(req: GoogleApiRequest): Promise<T> {
        if (only && ws !== only) return fine.send<T>(req);
        throw Object.assign(new Error(message), upstream === undefined ? {} : { upstream });
      },
    };
  };
  const coverage = async (ws: string) => driver.query<{ t: string; err: string | null }>(
    `select search_type as t, last_error as err from gsc_capture_coverage where workspace_id = $1 order by search_type`, [ws]);

  it('is counted as refused, not failed, on every pass; coverage holds the fixed text, never Google’s words; the detail still names it', async () => {
    await connect(workspaceId, 'production');
    const result = await captureGsc(driver, throwing('Pipedream proxy responded 403', words(SITE)), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['image', 'web'], queries: true, fresh: true,
    });
    expect(result).toMatchObject({ properties: 1, failed: 0, refused: 4, refusedProperties: 1 });
    expect(result.failures.map((f) => f.type)).toEqual(['query', 'image', 'web', 'fresh']);
    expect(await coverage(workspaceId)).toEqual([
      { t: 'image', err: GSC_REFUSED_ERROR }, { t: 'query', err: GSC_REFUSED_ERROR }, { t: 'web', err: GSC_REFUSED_ERROR },
    ]);
    expect(JSON.stringify(await coverage(workspaceId))).not.toMatch(/example|sufficient/);
    expect(failureDetail(result.failures)).toMatch(/^4 failed: .* 403 — "User does not have sufficient permission for site '<site as sent>'/);
  });

  it('a 403 that carries a token and the same words is a refusal too', async () => {
    await connect(workspaceId, 'production');
    const result = await captureGsc(driver, throwing('Pipedream proxy responded 403 (PERMISSION_DENIED)', words(SITE)), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['web'],
    });
    expect(result).toMatchObject({ failed: 0, refused: 1, refusedProperties: 1 });
  });

  it('any other refusal stays a failure as before, with its own message in coverage', async () => {
    const cases: Array<[Error | string, string | undefined]> = [
      ['Pipedream proxy responded 403', 'Search Console API has not been used in project 123 before or it is disabled.'],
      ['Pipedream proxy responded 403', 'User Rate Limit Exceeded'],
      ['Pipedream proxy responded 403 (ACCESS_TOKEN_SCOPE_INSUFFICIENT)', 'Request had insufficient authentication scopes.'],
      ['Pipedream proxy responded 403', undefined],
      ['Pipedream proxy responded 400', words(SITE)],
      ['Pipedream proxy responded 4031', words(SITE)],
      ['Google API responded 403 (PERMISSION_DENIED)', words(SITE)],
      ['Pipedream proxy responded 403', ` ${words(SITE)}`],
    ];
    for (const [message, upstream] of cases) {
      await driver.exec('delete from gsc_capture_coverage');
      await driver.exec('delete from connections');
      await connect(workspaceId, 'production');
      const result = await captureGsc(driver, throwing(String(message), upstream), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] });
      expect([message, result.failed, result.refused, result.refusedProperties]).toEqual([message, 1, 0, 0]);
      expect(await coverage(workspaceId)).toEqual([{ t: 'web', err: String(message) }]);
    }
  });

  it('an error that is not the proxy’s answer is never a refusal, whatever it carries', async () => {
    await connect(workspaceId, 'production');
    const e = Object.assign(new TypeError('fetch failed'), { upstream: words(SITE) });
    const result = await captureGsc(driver, () => ({ async send<T>(): Promise<T> { throw e; } }), { environment: 'production', today: '2026-09-29', sha: 's', types: ['web'] });
    expect(result).toMatchObject({ failed: 1, refused: 0, refusedProperties: 0 });
  });

  it('the run fails on a refusal only when it tried at least two properties and every one was refused', async () => {
    const run = (only?: string) => captureGsc(driver, throwing('Pipedream proxy responded 403', words(SITE), only), {
      environment: 'production', today: '2026-09-29', sha: 's', types: ['web'],
    });
    await connect(workspaceId, 'production');
    const one = await run();
    expect([one.properties, one.refusedProperties, captureRunFailed(one)]).toEqual([1, 1, false]);
    const other = (await db.createWorkspace(`other-${Math.random()}`)).workspace_id;
    await connect(other, 'production');
    const both = await run();
    expect([both.properties, both.refusedProperties, captureRunFailed(both)]).toEqual([2, 2, true]);
    const half = await run(workspaceId);
    expect([half.properties, half.refusedProperties, half.failed, captureRunFailed(half)]).toEqual([2, 1, 0, false]);
  });

  it('captureRunFailed: any failure that is not a refusal fails the run, as before', () => {
    expect(captureRunFailed({ properties: 3, failed: 1, refusedProperties: 0 })).toBe(true);
    expect(captureRunFailed({ properties: 3, failed: 1, refusedProperties: 1 })).toBe(true);
    expect(captureRunFailed({ properties: 3, failed: 0, refusedProperties: 2 })).toBe(false);
    expect(captureRunFailed({ properties: 0, failed: 0, refusedProperties: 0 })).toBe(false);
  });
});
