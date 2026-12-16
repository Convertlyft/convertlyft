import { describe, expect, it } from 'vitest';
import { crawlAge } from '../lib/tools/site';

/** CVL-446 #24: a page read says how old its crawl is, in words. */
describe('crawlAge', () => {
  const now = new Date('2026-10-22T09:00:00Z');
  it('counts whole UTC days since the crawl finished', () => {
    expect(crawlAge({ startedAt: '2026-10-19T23:50:00Z', finishedAt: '2026-10-20T00:10:00Z' }, now)).toEqual({
      as_of: '2026-10-20', days_old: 2,
      sentence: 'Read from the crawl of 2026-10-20 (2 days ago); the live page may have changed since. cvl_run_crawl starts a new crawl (dry_run: true says what it uses).',
    });
  });
  it('today, yesterday, and a running crawl by its start', () => {
    expect(crawlAge({ startedAt: '2026-10-22T01:00:00Z', finishedAt: null }, now)?.sentence).toMatch(/\(today\)/);
    expect(crawlAge({ startedAt: '2026-10-21T01:00:00Z', finishedAt: '2026-10-21T02:00:00Z' }, now)?.sentence).toMatch(/\(yesterday\)/);
  });
  it('null without a date, or with one after today', () => {
    expect(crawlAge({ startedAt: '', finishedAt: null }, now)).toBeNull();
    expect(crawlAge({ startedAt: '2026-10-23T01:00:00Z', finishedAt: null }, now)).toBeNull();
  });
});
