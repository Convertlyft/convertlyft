import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REC_MAX_UPLOADS_PER_RECORDING } from '../../db/src/rec-ingest';

/**
 * CVL-569: the recorder's early upload (vendor/clarity-js upload.ts) must never trip the server's limits: a page that
 * changes a lot sends more uploads, and a 429 or the per-recording cap would stop its recording altogether.
 */
const src = readFileSync(resolve(process.cwd(), 'packages/tracker/vendor/clarity-js/src/data/upload.ts'), 'utf8');
const types = readFileSync(resolve(process.cwd(), 'packages/tracker/vendor/clarity-js/types/data.ts'), 'utf8');
const route = readFileSync(resolve(process.cwd(), 'staging/api/replay/rec.mjs'), 'utf8'); // read as text: untyped .mjs
const num = (re: RegExp, text: string): number => {
  const m = text.match(re);
  expect(m, String(re)).not.toBeNull();
  return Function(`return (${m![1]})`)() as number; // a plain arithmetic literal such as 32 * 1024
};
const earlyBytes = num(/const EarlyUploadBytes = ([\d\s*]+);/, src);
const earlyGap = num(/const EarlyUploadGap = ([\d\s*]+);/, src);
const pageBudget = num(/PageBytesBudget = ([\d\s*]+),/, types);
const keepalive = num(/const KeepaliveBytes = ([\d\s*]+);/, src);
const REC_SESSION_RATE_PER_MIN = num(/export const REC_SESSION_RATE_PER_MIN = (\d+);/, route);

describe('the early upload stays inside the server limits', () => {
  it('a minute of early uploads (plus the timer\'s, at most 2) is far under the per-session rate', () => {
    expect(60_000 / earlyGap + 2).toBeLessThanOrEqual(REC_SESSION_RATE_PER_MIN / 4);
  });
  it('one page\'s early uploads, bounded by its byte budget, use at most a quarter of a recording\'s upload cap', () => {
    expect(Math.ceil(pageBudget / earlyBytes)).toBeLessThanOrEqual(REC_MAX_UPLOADS_PER_RECORDING / 4);
  });
  it('what an early upload leaves behind fits the keepalive budget (51 KB, under the 64 KB beacon cap)', () => {
    expect(earlyBytes).toBeLessThan(keepalive);
    expect(keepalive).toBeLessThan(64 * 1024);
  });
});
