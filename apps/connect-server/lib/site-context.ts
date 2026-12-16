/**
 * THE SITE'S CONTEXT, AS THE DRAFTS READ IT (SEO wave 3, unit D; migration
 * 0228 `seo_site_context`).
 *
 * The owner writes it on the SEO room's Context screen (apps/web
 * seo-site-context.mjs). The content lane adds it to a draft's brief as
 * guidance on who the copy is for and how to write it — and says, in the
 * brief, that it is NOT a source of facts. The spine's rule stands: the page's
 * own words are the only facts a draft may use, and `groundDraft` still drops
 * a block carrying a figure the page never said, wherever the model got it.
 *
 * A READ THAT FAILS IS NO CONTEXT. A draft is the owner's paid press; it must
 * not fail because this optional read did (a database the migration has not
 * reached yet, a slow moment). It is logged and the draft goes ahead without.
 */
import type { PgDriver } from './connections-store.ts';

/** The columns, in the room's order, with the label the brief gives each.
 *  tests/site-context.test.ts holds the keys to the room's (site-context.js). */
export const SITE_CONTEXT_FIELDS = [
  ['overview', 'What the site is'],
  ['market', 'Where it sells'],
  ['goal', 'Current goal'],
  ['positioning', 'Positioning'],
  ['writing', 'How to write for it'],
  ['rivals', 'Rivals'],
] as const;

export type SiteContext = Record<(typeof SITE_CONTEXT_FIELDS)[number][0], string>;

const KEYS = SITE_CONTEXT_FIELDS.map(([key]) => key);

/** The workspace's context, or null when none is saved or it could not be read. */
export async function readSiteContext(db: PgDriver, ws: string): Promise<SiteContext | null> {
  try {
    const rows = await db.query<SiteContext>(`select ${KEYS.join(', ')} from seo_site_context where workspace_id = $1`, [ws]);
    return rows[0] ?? null;
  } catch (error) {
    console.error('[site-context] could not read the site context', error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** The brief's context block, or '' when the owner wrote nothing. */
export function siteContextBrief(ctx: SiteContext | null): string {
  if (!ctx) return '';
  const lines = SITE_CONTEXT_FIELDS
    .map(([key, label]) => [label, String(ctx[key] ?? '').trim()] as const)
    .filter(([, value]) => value !== '')
    .map(([label, value]) => `${label}: ${value}`);
  if (lines.length === 0) return '';
  return [
    '',
    'WHAT THE OWNER WROTE ABOUT THE SITE — for who the copy is for, its tone and what to avoid.',
    'It is not a source of facts: every fact, figure or claim in the copy must come from the page’s own words above.',
    ...lines,
  ].join('\n');
}
