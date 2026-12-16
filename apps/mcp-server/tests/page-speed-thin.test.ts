import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { createWorkspace } from '../../../packages/db/src/seed';
import { MIN_SAMPLE } from '../../../packages/db/src/behaviour-rules';
import { pageSpeed } from '../lib/tools/speed';

// CVL-462 row 26 (MCP-307): LIMIT 15 by p75 LCP ran before the minimum-sample filter, so slow, thin pages took the
// slots and readable pages were dropped; pages_read and the thin count described only the truncated set.
let driver: PgDriver;
let ws: string;
beforeAll(async () => {
  driver = await openDriver({ memory: true });
  ws = (await createWorkspace(driver, 'speed')).workspace_id;
  const rows: string[] = [];
  const add = (path: string, n: number, lcp: number) => {
    for (let i = 0; i < n; i++) rows.push(`('${ws}', gen_random_uuid(), 'web_vitals', gen_random_uuid(), 's${path}${i}', '${path}', '2026-10-20T12:00:00Z', now(), '{"lcp": ${lcp}}'::jsonb)`);
  };
  for (let p = 0; p < 20; p++) add(`/thin-${p}`, MIN_SAMPLE - 1, 9000); // twenty slow, thin pages
  add('/readable', MIN_SAMPLE, 1200);
  await driver.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, properties) values ${rows.join(',')}`);
});
afterAll(() => driver.close());

describe('cvl_page_speed (MCP-307)', () => {
  it('a readable page is reported though twenty slower thin pages exist, and every page is counted', async () => {
    const out = (await pageSpeed.run({ db: driver, workspaceId: ws, reportZone: 'UTC' } as never, { from: '2026-10-20', to: '2026-10-20' })) as Record<string, any>;
    expect(out.pages.map((p: { path: string }) => p.path)).toEqual(['/readable']);
    expect(out.pages_read).toBe(21);
    expect(out.note).toContain('20 page(s)');
  });
});
