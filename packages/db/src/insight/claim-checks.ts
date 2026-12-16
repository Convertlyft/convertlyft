import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../driver';
import type { ClaimCheck } from './do-line';

/** One checked line (a Do line or a banner) and its claims, as claim_checks (0395) stores it. */
export type CheckedLine = {
  surface: 'do_line' | 'banner';
  ref: string;
  worded: string | null;
  shown: boolean;
  reason: string | null;
  language: string;
  siteType: string | null;
  wordModel: string;
  promptVersion: string;
  jevVersion: string;
  floor: number;
  /** S12b (0477): the facts the claims were checked against, for the second checker, and the playbook and
   *  facts versions a floor is proven on. Absent on a caller from before; such rows are never labelled. */
  facts?: Record<string, unknown> | null;
  playbookVersion?: string | null;
  factsVersion?: string | null;
  /** What wording and checking this line cost the platform (never the owner's credits). */
  costUsd: number;
  checks: ClaimCheck[];
};

/**
 * CVL-388 S12: store one checked line. One row per claim; a line refused before any Jev call is one row
 * with no claim, so the shadow data S12b reads counts every attempt. The line's cost rides on its first row.
 */
export async function recordClaimChecks(db: PgDriver, workspaceId: string, l: CheckedLine): Promise<void> {
  const rows = l.checks.length ? l.checks : [null];
  const lineId = randomUUID();
  for (const [i, c] of rows.entries()) {
    await db.exec(
      `insert into claim_checks (workspace_id, line_id, surface, ref, worded, claim, kind, label, confidence, shown, reason, floor,
                                 language, site_type, word_model, prompt_version, jev_version, cost_usd,
                                 facts, playbook_version, facts_version)
       values ($1, $18, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $19::jsonb, $20, $21)`,
      [workspaceId, l.surface, l.ref, l.worded, c?.claim ?? null, c?.kind ?? null, c?.label ?? null, c?.confidence ?? null,
       l.shown, l.reason, l.floor, l.language, l.siteType, l.wordModel, l.promptVersion, l.jevVersion, i === 0 ? l.costUsd : 0, lineId,
       l.facts ? JSON.stringify(l.facts) : null, l.playbookVersion ?? null, l.factsVersion ?? null],
    );
  }
}

export type ShadowSummary = {
  kinds: { kind: string; claims: number; passFloor: number; labels: Record<string, number> }[];
  lines: { checked: number; shown: number; reasons: Record<string, number> };
  costUsd: number;
};

/**
 * CVL-388 S12 (for S12b): the shadow checks since `since`, every site. Per claim kind: how many claims,
 * how many came back "supported" at or above the floor they were checked with, and every label; per line:
 * how many were checked, shown, and why the rest fell back; and what it all cost the platform.
 */
export async function shadowSummary(db: PgDriver, since: string): Promise<ShadowSummary> {
  const kinds = await db.query<{ kind: string; label: string; n: number; pass: number }>(
    `select kind, label, count(*)::int n, count(*) filter (where label = 'supported' and confidence >= floor)::int pass
       from claim_checks where checked_at >= $1 and kind is not null group by kind, label order by kind, label`, [since]);
  const byKind = new Map<string, ShadowSummary['kinds'][number]>();
  for (const r of kinds) {
    const k = byKind.get(r.kind) ?? { kind: r.kind, claims: 0, passFloor: 0, labels: {} };
    k.claims += r.n; k.passFloor += r.pass; k.labels[r.label] = r.n;
    byKind.set(r.kind, k);
  }
  const lines = await db.query<{ reason: string | null; shown: boolean; n: number }>(
    `select reason, shown, count(*)::int n from (select distinct on (line_id) line_id, reason, shown from claim_checks where checked_at >= $1) l
      group by reason, shown order by reason`, [since]);
  const reasons: Record<string, number> = {};
  let checked = 0, shown = 0;
  for (const r of lines) { checked += r.n; if (r.shown) shown += r.n; else if (r.reason) reasons[r.reason] = (reasons[r.reason] ?? 0) + r.n; }
  const [c] = await db.query<{ usd: number | null }>(`select sum(cost_usd)::float8 usd from claim_checks where checked_at >= $1`, [since]);
  return { kinds: [...byKind.values()], lines: { checked, shown, reasons }, costUsd: c?.usd ?? 0 };
}
