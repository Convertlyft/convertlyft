import { describe, expect, it } from 'vitest';
import { attribution, conversionPathsTool } from '../lib/tools/attribution';
import { ToolFailure } from '../lib/registry';

// CVL-388 QA-012: Traffic's attribution card asked once per model (6 requests, each re-reading the same
// journeys). One call now answers every model from ONE read of the conversions and their visits.
const WS = '11111111-1111-4111-8111-111111111111';
const ALL = ['first', 'last', 'last_non_direct', 'linear', 'position', 'time_decay'];

function ctxCounting() {
  const sql: string[] = [];
  const db = { query: async (q: string) => { sql.push(q); return [] as never; }, exec: async () => {} };
  return { sql, ctx: { db, workspaceId: WS, reportZone: 'UTC', scopes: [], credential: null } as never };
}

describe('cvl_attribution — every model from one read', () => {
  it('six models: one conversions read, six results', async () => {
    const { sql, ctx } = ctxCounting();
    const out = (await attribution.run(ctx, { models: ALL, from: '2026-10-01', to: '2026-10-17' })) as { models: Array<{ model: string }> };
    expect(out.models.map((m) => m.model)).toEqual(ALL);
    expect(sql.filter((q) => q.includes('WITH conv AS'))).toHaveLength(1);
  });

  it('a model named twice, or one that does not exist, is refused', async () => {
    const { ctx } = ctxCounting();
    await expect(attribution.run(ctx, { models: ['first', 'first'] })).rejects.toBeInstanceOf(ToolFailure);
    await expect(attribution.run(ctx, { models: ['nope'] })).rejects.toBeInstanceOf(ToolFailure);
  });
});

// CVL-1016: both tools carry set_aside_likely_bot — a buyer whose only visits in the lookback were set aside as likely
// bots — next to no_tracked_visit, of which it is a part.
describe('cvl_attribution and cvl_conversion_paths say a set-aside buyer apart', () => {
  const P = '22222222-2222-4222-8222-222222222222';
  const ctx = {
    db: {
      query: async (q: string) => (q.includes('WITH conv AS')
        ? [{ key: 'o1', person: P, at: '2026-10-10T10:00:00.000Z', session_id: null, revenue: null, currency: null, rank: 1 }]
        : q.includes('AS bot')
          ? [{ person: P, session_id: 's1', at: '2026-10-01T10:00:00.000Z', detail: 'direct', channel: 'direct', platform: null, bot: true }]
          : []) as never,
      exec: async () => {},
    },
    workspaceId: WS, reportZone: 'UTC', scopes: [], credential: null,
  } as never;

  it('cvl_attribution', async () => {
    const out = await attribution.run(ctx, { models: ['last'], from: '2026-10-01', to: '2026-10-17' });
    expect(out).toMatchObject({ conversions: 1, no_tracked_visit: 1, set_aside_likely_bot: 1 });
  });

  it('cvl_conversion_paths', async () => {
    const out = await conversionPathsTool.run(ctx, { from: '2026-10-01', to: '2026-10-17' });
    expect(out).toMatchObject({ conversions: 1, no_tracked_visit: 1, set_aside_likely_bot: 1 });
  });
});
