// TRAFFIC › SOURCES (CVL-388 S15a), decided without a DOM. The sources are Traffic's channel codes with the two AI
// codes as one row (ai_tools) and any other code as unknown — apps/web/channel-sql.mjs TRAFFIC_SOURCE, which
// /sources and the MCP read: nine rows always, free shopping listings only where there were such visits (owner
// 2026-10-19). Opening a source lists its landing pages
// against that source's own average result rate — compared only where enough results were expected.
// Pinned by tests/sources-model-s15a.test.ts.
import { wholeRateText } from '../../../../../packages/db/src/rate-text';

/** A page is compared with its source's average only when its visits × that rate reach this many results. */
export const EXPECTED_FLOOR = 5;

/** channel-sql.mjs TRAFFIC_SOURCES, in order (pinned equal by tests/sources-model-s15a.test.ts). */
export const SOURCE_ROWS = ['paid', 'direct', 'organic_search', 'organic_shopping', 'social', 'campaign', 'ai_tools', 'referral', 'email', 'unknown'];
const SHOWN_WHEN_ANY = ['organic_shopping'];
const sourceOf = (code) => (code === 'llm_referral' || code === 'ai_referral' ? 'ai_tools' : SOURCE_ROWS.includes(code) && code !== 'ai_tools' ? code : 'unknown');

/** /analytics' channel rows as Traffic's sources: every source (0 where none), summed by source, carried fields kept. */
export function toSources(channels) {
  const by = new Map(SOURCE_ROWS.map((s) => [s, { channel: s, sessions: 0, conversions: 0, withClickId: 0 }]));
  for (const c of channels ?? []) {
    const r = by.get(sourceOf(c.channel));
    r.sessions += c.sessions ?? 0;
    r.conversions += c.conversions ?? 0;
    r.withClickId += c.withClickId ?? 0;
  }
  return [...by.values()].filter((r) => r.sessions > 0 || !SHOWN_WHEN_ANY.includes(r.channel));
}

const pct = (r) => wholeRateText(r);
// One decimal, never 0× (a page with results below a tenth of the average still reads 0.1×).
const times = (x) => `${Math.max(0.1, Math.round(x * 10) / 10)}×`;

/** One source's landing pages from /sources' `pages`, most visits first, each against the source's average. */
export function landingRows(pages, source) {
  const avg = source.visits > 0 ? source.conversions / source.visits : 0;
  return (pages ?? [])
    .filter((p) => p.source === source.source)
    .sort((a, b) => b.visits - a.visits || a.path.localeCompare(b.path))
    .map((p) => {
      const rate = p.visits > 0 ? p.conversions / p.visits : 0;
      const expected = Math.round(p.visits * avg * 10) / 10;
      let vs;
      if (avg === 0) vs = { kind: 'none', text: 'No results from this source to compare with' };
      else if (expected < EXPECTED_FLOOR) vs = { kind: 'few', text: 'Too few visits to compare' };
      else {
        const ratio = Math.round((rate / avg) * 10) / 10;
        const kind = ratio > 1 ? 'up' : ratio < 1 ? 'down' : 'level';
        vs = { kind, ratio, text: `${times(rate / avg)} this source’s average (${pct(avg)})` };
      }
      return { path: p.path || '/', visits: p.visits, conversions: p.conversions, rate, expected, vs };
    });
}
