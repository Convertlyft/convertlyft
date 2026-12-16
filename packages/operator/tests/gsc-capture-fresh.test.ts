/**
 * CVL-969 (owner 17 Nov: "please fix"): the stored Search Console data ran three or more days behind what Google's own
 * Search Console shows, because the capture asks for dataState 'final' only and ends four days back.
 *
 * The seam is `captureGsc(db, transportFor, { fresh: true })` on the real migrations (pglite) with a fake Google:
 *   (a) the final capture stays the source of truth: its tables and coverage end where they did;
 *   (b) a fresh pass asks for the day after the final end through yesterday, web, dataState 'all', and writes those
 *       days to gsc_page_day_fresh / seo_gsc_query_day_fresh (0597), never to coverage;
 *   (c) the next run replaces the property's provisional set whole: a day gone final does not linger;
 *   a failed fresh read keeps the last good set and counts as a failure; without `fresh` nothing of this runs.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '@convertlyft/db';
import type { PgDriver } from '../../db/src/driver';
import type { GoogleApiRequest, GoogleTransport } from '../src/google-transport';
import { captureGsc } from '../src/gsc-capture';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

const SITE = 'sc-domain:example.com';
const PAGE = 'https://example.com/';

interface Asked { dataState: string; searchType: string; startDate: string; endDate: string; dimensions: string[] }

/** One row per day (and per query) in the window; `clicks` lets a test tell two runs apart; `refuseFresh` fails 'all'. */
function fakeGoogle(asked: Asked[], o: { clicks?: number; refuseFresh?: boolean } = {}): () => GoogleTransport {
  return () => ({
    async send<T>(req: GoogleApiRequest): Promise<T> {
      const b = req.data as Asked & { startRow?: number; rowLimit: number };
      asked.push({ dataState: b.dataState, searchType: b.searchType, startDate: b.startDate, endDate: b.endDate, dimensions: b.dimensions });
      if (o.refuseFresh && b.dataState === 'all') throw new Error('Pipedream proxy responded 503');
      const rows: Array<{ keys: string[]; clicks: number; impressions: number; ctr: number; position: number }> = [];
      for (let d = new Date(`${b.startDate}T00:00:00Z`); d <= new Date(`${b.endDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const day = d.toISOString().slice(0, 10);
        const keys = b.dimensions.includes('query') ? [day, 'plus g', PAGE] : [day, PAGE];
        rows.push({ keys, clicks: o.clicks ?? 1, impressions: 10, ctr: 0.1, position: 4.5 });
      }
      const start = b.startRow ?? 0;
      return { rows: rows.slice(start, start + b.rowLimit) } as T;
    },
  });
}

const run = (today: string, transport: () => GoogleTransport, fresh = true) =>
  captureGsc(driver, transport, { environment: 'production', today, sha: 'abc1234', types: ['web'], queries: true, backfill: true, fresh });

const days = async (table: string): Promise<string[]> =>
  (await driver.query<{ day: string }>(`select distinct day::text as day from ${table} where workspace_id = $1 order by 1`, [ws])).map((r) => r.day);
const clicks = async (table: string): Promise<number[]> =>
  (await driver.query<{ c: number }>(`select distinct clicks as c from ${table} where workspace_id = $1`, [ws])).map((r) => Number(r.c));
const coverage = async () =>
  driver.query<{ search_type: string; through: string; last_error: string | null }>(
    `select search_type, covered_through::text as through, last_error from gsc_capture_coverage where workspace_id = $1 order by 1`, [ws]);
const maxDay = async (table: string) =>
  (await driver.query<{ m: string | null }>(`select max(day)::text as m from ${table} where workspace_id = $1`, [ws]))[0]!.m;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await driver.exec('delete from connections');
  ws = (await db.createWorkspace(`fresh-${Math.random()}`)).workspace_id;
  await driver.exec(
    `insert into connections (workspace_id, provider, environment, status, asset_ref, pipedream_account_id)
     values ($1, 'google_search_console', 'production', 'connected', $2, 'apn_1')`, [ws, SITE]);
});

describe('CVL-969 — the fresh pass', () => {
  it('asks web, dataState all, for the day after the final end through yesterday: page × day and date × query × page', async () => {
    const asked: Asked[] = [];
    await run('2026-09-29', fakeGoogle(asked));
    const fresh = asked.filter((a) => a.dataState === 'all');
    expect(fresh).toEqual([
      { dataState: 'all', searchType: 'web', startDate: '2026-09-26', endDate: '2026-09-28', dimensions: ['date', 'page'] },
      { dataState: 'all', searchType: 'web', startDate: '2026-09-26', endDate: '2026-09-28', dimensions: ['date', 'query', 'page'] },
    ]);
    // Every other request is still the final read, ending four days back.
    expect(asked.filter((a) => a.dataState !== 'all').every((a) => a.dataState === 'final' && a.endDate <= '2026-09-25')).toBe(true);
  });

  it('writes the provisional days to the fresh tables only: the final tables and coverage end where they did', async () => {
    await run('2026-09-29', fakeGoogle([]));
    expect(await days('gsc_page_day_fresh')).toEqual(['2026-09-26', '2026-09-27', '2026-09-28']);
    expect(await days('seo_gsc_query_day_fresh')).toEqual(['2026-09-26', '2026-09-27', '2026-09-28']);
    expect(await maxDay('gsc_page_day')).toBe('2026-09-25');
    expect(await maxDay('seo_gsc_query_day')).toBe('2026-09-25');
    expect(await coverage()).toEqual([
      { search_type: 'query', through: '2026-09-25', last_error: null },
      { search_type: 'web', through: '2026-09-25', last_error: null },
    ]);
  });

  it('the next run replaces the set whole: a day that has gone final leaves, the new days come in', async () => {
    await run('2026-09-29', fakeGoogle([], { clicks: 1 }));
    await run('2026-09-30', fakeGoogle([], { clicks: 2 }));
    expect(await days('gsc_page_day_fresh')).toEqual(['2026-09-27', '2026-09-28', '2026-09-29']);
    expect(await days('seo_gsc_query_day_fresh')).toEqual(['2026-09-27', '2026-09-28', '2026-09-29']);
    expect(await clicks('gsc_page_day_fresh')).toEqual([2]);
    expect(await clicks('seo_gsc_query_day_fresh')).toEqual([2]);
    expect(await maxDay('gsc_page_day')).toBe('2026-09-26');
  });

  it('a refused fresh read keeps the last good set, counts one failure and leaves coverage clean', async () => {
    await run('2026-09-29', fakeGoogle([], { clicks: 1 }));
    const r = await run('2026-09-30', fakeGoogle([], { clicks: 2, refuseFresh: true }));
    expect(r.failed).toBe(1);
    // CVL-1013: named as the fresh pass, the property masked.
    expect(r.failures).toEqual([{ property: `${ws.slice(0, 8)} ${createHash('md5').update(SITE).digest('hex').slice(0, 8)}`, type: 'fresh', kind: '503' }]);
    expect(await days('gsc_page_day_fresh')).toEqual(['2026-09-26', '2026-09-27', '2026-09-28']);
    expect(await clicks('seo_gsc_query_day_fresh')).toEqual([1]);
    expect((await coverage()).map((c) => [c.through, c.last_error])).toEqual([['2026-09-26', null], ['2026-09-26', null]]);
  });

  // BL review of #2631 (G4): a stop (lost lease, closed window: StopRun) during the fresh read stops the run, never
  // swallowed as one failed property; nothing half-read is written.
  it('a stop during the fresh read stops the run (stoppedEarly), is not counted failed, and writes nothing', async () => {
    let armed = false;
    const inner = fakeGoogle([]);
    const transport = () => {
      const t = inner();
      return { async send<T>(req: GoogleApiRequest): Promise<T> {
        if ((req.data as Asked).dataState === 'all') armed = true; // the page read is served; the query read is next
        return t.send<T>(req);
      } };
    };
    const r = await captureGsc(driver, transport, { environment: 'production', today: '2026-09-29', sha: 'abc1234', types: ['web'],
      queries: true, backfill: true, fresh: true, mayContinue: () => !armed });
    expect([r.failed, r.stoppedEarly]).toEqual([0, 1]);
    expect(await days('gsc_page_day_fresh')).toEqual([]);
    expect(await days('seo_gsc_query_day_fresh')).toEqual([]);
  });

  it('without `fresh` (the --new-only run): no dataState all request and nothing in the fresh tables', async () => {
    const asked: Asked[] = [];
    await run('2026-09-29', fakeGoogle(asked), false);
    expect(asked.some((a) => a.dataState === 'all')).toBe(false);
    expect(await days('gsc_page_day_fresh')).toEqual([]);
    expect(await days('seo_gsc_query_day_fresh')).toEqual([]);
  });
});
