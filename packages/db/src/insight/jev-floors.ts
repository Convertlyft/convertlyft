import type { PgDriver } from '../driver';
import type { ClaimKind } from './do-line';

/**
 * CVL-388 S12b: what a floor is proven on. Every Do-line check stores these (claim_checks, 0477), every
 * jev_floors row is keyed by them, and a floor counts only while all five are what runs today: a new Jev
 * version, writing model, prompt, playbook pin or facts shape re-calibrates every group.
 */
export type Versions = { jev: string; wordModel: string; prompt: string; playbook: string; facts: string };

/** The group a site's lines fall in. A site with no type yet is its own group, never another's. */
export const siteGroup = (siteType: string | null | undefined) => siteType || 'unknown';

/** Each kind's proven floor for this language and site type, live today; a kind not here is not shown. */
export async function liveFloors(db: PgDriver, language: string, siteType: string | null, v: Versions): Promise<Partial<Record<ClaimKind, number>>> {
  const rows = await db.query<{ kind: ClaimKind; floor: number }>(
    `select kind, floor::float8 floor from jev_floors
      where live and floor is not null and language = $1 and site_type = $2
        and jev_version = $3 and word_model = $4 and prompt_version = $5 and playbook_version = $6 and facts_version = $7`,
    [language, siteGroup(siteType), v.jev, v.wordModel, v.prompt, v.playbook, v.facts]);
  return Object.fromEntries(rows.map((r) => [r.kind, r.floor]));
}
