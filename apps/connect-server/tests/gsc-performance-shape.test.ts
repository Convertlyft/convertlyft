import { describe, expect, it } from 'vitest';
import {
  clampToCover,
  filterGroups,
  parseFilters,
  periodSource,
  previousPeriod,
  resolvePeriod,
  sumTotals,
  topRows,
} from '../lib/gsc-performance-shape.ts';

// SEO wave 4 (C): which dates a Search Console view covers, and where each
// period is read from — the copy or Google.

const COVER = { from: '2025-05-30', through: '2026-10-01' };

describe('resolvePeriod', () => {
  it('a preset ends on the last day the copy holds, so the default view never needs Google', () => {
    expect(resolvePeriod({ range: '28', from: null, to: null }, '2026-10-01', '2026-10-06')).toEqual({ from: '2026-09-04', to: '2026-10-01' });
    expect(resolvePeriod({ range: '7', from: null, to: null }, '2026-10-01', '2026-10-06')).toEqual({ from: '2026-09-25', to: '2026-10-01' });
    expect(resolvePeriod({ range: '90', from: null, to: null }, '2026-10-01', '2026-10-06')).toEqual({ from: '2026-07-04', to: '2026-10-01' });
  });
  it('defaults to 28 days, and ends three days ago with no copy yet', () => {
    expect(resolvePeriod({ range: null, from: null, to: null }, null, '2026-10-06')).toEqual({ from: '2026-09-06', to: '2026-10-03' });
  });
  it('takes two dates as given, and refuses a bad pair or an unknown preset', () => {
    expect(resolvePeriod({ range: null, from: '2026-08-01', to: '2026-08-31' }, '2026-10-01', '2026-10-06')).toEqual({ from: '2026-08-01', to: '2026-08-31' });
    expect(resolvePeriod({ range: null, from: '2026-08-31', to: '2026-08-01' }, null, '2026-10-06')).toBeNull();
    expect(resolvePeriod({ range: null, from: '2026-08-01', to: null }, null, '2026-10-06')).toBeNull();
    expect(resolvePeriod({ range: null, from: '2024-01-01', to: '2026-08-01' }, null, '2026-10-06')).toBeNull();
    expect(resolvePeriod({ range: '30', from: null, to: null }, null, '2026-10-06')).toBeNull();
  });
});

describe('previousPeriod', () => {
  it('is the same number of days, immediately before', () => {
    expect(previousPeriod({ from: '2026-09-04', to: '2026-10-01' })).toEqual({ from: '2026-08-07', to: '2026-09-03' });
    expect(previousPeriod({ from: '2026-10-01', to: '2026-10-01' })).toEqual({ from: '2026-09-30', to: '2026-09-30' });
  });
});

describe('parseFilters and filterGroups', () => {
  it('accepts Google’s three devices and an alpha-3 country, and nothing else', () => {
    expect(parseFilters('mobile', 'ARE')).toEqual({ device: 'MOBILE', country: 'are' });
    expect(parseFilters(null, null)).toEqual({ device: null, country: null });
    expect(parseFilters('phone', null)).toBeNull();
    expect(parseFilters(null, 'ae')).toBeNull();
    expect(parseFilters(null, 'us;a')).toBeNull();
  });
  it('turns them into one AND group, or none', () => {
    expect(filterGroups({ device: null, country: null })).toBeUndefined();
    expect(filterGroups({ device: 'MOBILE', country: 'are' })).toEqual([{ filters: [
      { dimension: 'device', operator: 'equals', expression: 'MOBILE' },
      { dimension: 'country', operator: 'equals', expression: 'are' },
    ] }]);
  });
});

describe('periodSource — Google only for what the copy cannot answer', () => {
  const p = { from: '2026-09-04', to: '2026-10-01' };
  it('the copy, when it holds the whole period and no filter is on', () => {
    expect(periodSource(p, COVER, false, false)).toBe('stored');
    expect(periodSource(p, COVER, false, true)).toBe('stored');
  });
  it('Google, for a device or country split, which the copy does not hold', () => {
    expect(periodSource(p, COVER, true, false)).toBe('live');
  });
  it('dates outside the copy: Google only when the owner asked, else cut to what is held', () => {
    const late = { from: '2026-09-20', to: '2026-10-03' };
    expect(periodSource(late, COVER, false, false)).toBe('clamped');
    expect(clampToCover(COVER, late)).toEqual({ from: '2026-09-20', to: '2026-10-01' });
    expect(periodSource(late, COVER, false, true)).toBe('live');
    expect(periodSource(p, null, false, false)).toBe('none');
    expect(periodSource({ from: '2024-01-01', to: '2024-01-31' }, COVER, false, false)).toBe('none');
  });
});

describe('sumTotals and topRows', () => {
  it('page-basis totals with an impression-weighted position', () => {
    expect(sumTotals([
      { clicks: 8, impressions: 200, position: 4 },
      { clicks: 2, impressions: 100, position: 10 },
    ])).toEqual({ clicks: 10, impressions: 300, ctr: 10 / 300, position: (800 + 1000) / 300 });
    expect(sumTotals([])).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: 0 });
  });
  it('keeps the most-shown rows first and cuts to the limit', () => {
    const rows = [{ clicks: 1, impressions: 5 }, { clicks: 9, impressions: 50 }, { clicks: 3, impressions: 50 }];
    expect(topRows(rows, 2)).toEqual([{ clicks: 9, impressions: 50 }, { clicks: 3, impressions: 50 }]);
  });
});
