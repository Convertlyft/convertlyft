/**
 * #4 (touch-ups 2026-10-11): which windows the weekly job reads under
 * `INSIGHT_TIERS`, and the old-vs-new comparison `--dry-run --json` prints.
 *
 * TIERS ON: levels are judged on the last 28 days, changes are this week
 * against the 28 days before it, and facts and presence are this week. TIERS
 * OFF / SHADOW: this week against the week before, exactly as before.
 */

import type { PgDriver } from '../../packages/db/src/driver';
import type { WorkspaceFunnel } from '../../packages/db/src/funnels';
import { buildSignals, type SeoWindow } from '../../packages/db/src/insight/signals';
import type { SignalSet } from '../../packages/db/src/insight/types';
import type { EngineOutput } from '../../packages/db/src/insight/engine';
import type { PageTypeLookup } from '../../packages/db/src/insight/type-gate';
import { heatmapWindow, shift, windowFor } from './windows';

export const WINDOW_DAYS = 7;
export const LEVEL_DAYS = 28;

export interface Windows {
  from: string;
  to: string;
  /** This week's SEO digest — the weekly cycle drafts against it. */
  seo: SeoWindow | null;
  /** This week against the week before — tiers off and shadow. */
  old?: SignalSet;
  /** This week against the 28 days before (`set`), and the last 28 days (`level`). */
  tiered?: { set: SignalSet; level: SignalSet };
}

export async function readWindows(
  db: PgDriver,
  ws: string,
  to: string,
  funnels: WorkspaceFunnel[],
  /** `sessions`: read distinct sessions for this week's friction and errors
   *  (every mode but off). Only this week's window needs them: presence rules
   *  read this week, and no rule reads them from a comparison window.
   *  `heatmap: false` skips the heatmap aggregate (CVL-863 A2: a crawl-day run).
   *  `crawlDay` (CVA-219) reads this week's visits and crawl only, and no other window: every set is this week's. */
  need: { old: boolean; tiered: boolean; sessions: boolean; heatmap?: boolean; crawlDay?: boolean },
  /** PT13: the page types the crawl digest sets deliberate pages aside by (trusted ones only). */
  pageTypes?: PageTypeLookup,
): Promise<Windows> {
  const from = shift(to, -(WINDOW_DAYS - 1));
  if (need.crawlDay) {
    const raw = await windowFor(db, ws, from, to, funnels, { pageTypes, crawlDay: true });
    const week = buildSignals(raw);
    return { from, to, seo: raw.seo ?? null, ...(need.old ? { old: week } : {}), ...(need.tiered ? { tiered: { set: week, level: week } } : {}) };
  }
  const current = await windowFor(db, ws, from, to, funnels, { sessionCounts: need.sessions, pageTypes });
  // Current window only — see `heatmapWindow`.
  if (need.heatmap !== false) current.heatmap = await heatmapWindow(db, ws, from);
  const out: Windows = { from, to, seo: current.seo ?? null };
  const priorTo = shift(from, -1);
  if (need.old) {
    const prior = await windowFor(db, ws, shift(priorTo, -(WINDOW_DAYS - 1)), priorTo, funnels, { sessionCounts: false });
    out.old = buildSignals(current, prior);
  }
  if (need.tiered) {
    const prior28 = await windowFor(db, ws, shift(priorTo, -(LEVEL_DAYS - 1)), priorTo, funnels, { seo: false, sessionCounts: false });
    const level = await windowFor(db, ws, shift(to, -(LEVEL_DAYS - 1)), to, funnels, { seo: false, sessionCounts: false });
    out.tiered = { set: buildSignals(current, prior28), level: buildSignals(level) };
  }
  return out;
}

const countBy = (held: EngineOutput['suppressed']): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const h of held) out[h.code ?? 'refused'] = (out[h.code ?? 'refused'] ?? 0) + 1;
  return out;
};

/** One workspace's old-vs-new outcome, candidate by candidate, suppressed
 *  included — the back-test the owner asked for before #4 ships (Q11). */
export function compareRuns(oldRun: EngineOutput, newRun: EngineOutput) {
  const rows = new Map<string, { ruleId: string; stableKey: string; title: string | null; old: string; new: string }>();
  const row = (ruleId: string, stableKey: string) => {
    const key = `${ruleId}|${stableKey}`;
    const r = rows.get(key) ?? { ruleId, stableKey, title: null, old: 'not fired', new: 'not fired' };
    rows.set(key, r);
    return r;
  };
  for (const i of oldRun.insights) Object.assign(row(i.ruleId, i.stableKey), { title: i.title, old: `listed #${i.rank}` });
  for (const h of oldRun.suppressed) row(h.ruleId, h.stableKey).old = `held: ${h.code ?? 'refused'}`;
  for (const i of newRun.insights) {
    Object.assign(row(i.ruleId, i.stableKey), { title: i.title, new: `${i.strength ?? 'listed'} #${i.rank}` });
  }
  for (const h of newRun.suppressed) row(h.ruleId, h.stableKey).new = `held: ${h.code ?? 'refused'}`;
  return {
    old: { listed: oldRun.insights.length, held: countBy(oldRun.suppressed) },
    new: {
      listed: newRun.insights.length,
      likely: newRun.insights.filter((i) => i.strength === 'likely').length,
      early: newRun.insights.filter((i) => i.strength === 'early').length,
      held: countBy(newRun.suppressed),
    },
    candidates: [...rows.values()],
  };
}
