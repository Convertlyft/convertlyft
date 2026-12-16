import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { SEO_RANK_BATCH_RUN_TYPE, type ClaimedRunInfo } from '@convertlyft/db';
import { dispatchRun, scheduleReportRuns } from '../src/operator-dispatch';
import { OPERATOR_OF } from '../src/operator-packs';

/**
 * THE OPERATOR'S WRITTEN REPORTS ARE SWITCHED OFF (owner decision, 2026-09-29).
 *
 * Its first real run had a model narrate six reports and the honesty gate
 * withheld all six. The narration stops; the data runs stay. So, unless the
 * deployment sets OPERATOR_NARRATION=1:
 *
 *   - a narrated run class ends at once, terminal, with no vendor pull and no
 *     model call — whichever door created it (the weekly schedule, REST
 *     /api/operator/run, MCP cvl_operator_run, a leftover row). Terminal on
 *     purpose: a re-claimable outcome would be claimed again by the very next
 *     sweep, and `sweepUntilIdle` would never go idle;
 *   - the worker's --schedule step creates no report rows at all;
 *   - the rank batch runs exactly as before. It is a data run with no model.
 */

const run = (runType: string): ClaimedRunInfo =>
  ({ id: 'r-1', workspace_id: 'w-1', run_type: runType, run_date: '2026-10-05', attempt: 1 }) as ClaimedRunInfo;

function lanes() {
  return {
    rankBatch: vi.fn(async () => ({ outcome: 'published' as const })),
    narrated: vi.fn(async () => ({ outcome: 'published' as const })),
    alert: vi.fn(),
  };
}

const OFF = {};
const ON = { OPERATOR_NARRATION: '1' };

describe('with narration switched off', () => {
  for (const runType of Object.keys(OPERATOR_OF)) {
    it(`${runType} ends terminal without pulling or narrating`, async () => {
      const l = lanes();
      const out = await dispatchRun(run(runType), l, OFF);
      expect(out.outcome).toBe('aborted_script');
      expect(out.error).toMatch(/narration is switched off/);
      expect(l.narrated).not.toHaveBeenCalled();
      expect(l.rankBatch).not.toHaveBeenCalled();
    });
  }

  it('still runs the rank batch, which is data and no model', async () => {
    const l = lanes();
    const out = await dispatchRun(run(SEO_RANK_BATCH_RUN_TYPE), l, OFF);
    expect(out.outcome).toBe('published');
    expect(l.rankBatch).toHaveBeenCalledTimes(1);
  });

  it('schedules no weekly report rows', async () => {
    const db = { query: vi.fn(async () => []) };
    expect(await scheduleReportRuns(db as never, '2026-10-05', '2026-10-05T04:30:00Z', OFF)).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('the worker', () => {
  // Source, not an import: operator-worker.ts ends in main(), so importing it
  // boots a worker. It must schedule through the switch, never around it.
  it('schedules through scheduleReportRuns, not scheduleRuns directly', () => {
    const worker = readFileSync(fileURLToPath(new URL('../../../scripts/operator-worker.ts', import.meta.url)), 'utf8');
    expect(worker).toMatch(/await scheduleReportRuns\(db, /);
    expect(worker).not.toMatch(/await scheduleRuns\(/);
    expect(worker).toMatch(/dispatchRun\(run, \{/);
  });
});

describe('with narration switched on', () => {
  it('narrates as before', async () => {
    const l = lanes();
    await dispatchRun(run('seo_scheduled_report'), l, ON);
    expect(l.narrated).toHaveBeenCalledTimes(1);
  });

  it('schedules the weekly report rows as before', async () => {
    const db = { query: vi.fn(async () => [{ workspace_id: 'w-1' }]) };
    expect(await scheduleReportRuns(db as never, '2026-10-05', '2026-10-05T04:30:00Z', ON)).toEqual(['w-1']);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});
