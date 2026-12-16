import type { PgDriver } from '../driver';
import type { FormPurpose } from './forms';
import { classifyFormByRules, recordTagForm, type FormDesc } from './tag-forms';

/**
 * FORMS S3 — THE HISTORY RELABEL (owner-approved 2026-10-16, platform-wide; one reversible job).
 *
 * Form events stored before the tag sent a fingerprint carry only form_action, form_id, form_name,
 * field_count and field_types (email / tel / search / other). This job gives each stored form SHAPE a
 * history fingerprint (`historySig`), registers it in form_purposes — named by the shared rules only
 * where that metadata PROVES what it is (`historyPurpose`), else Not sorted yet, for the owner's one
 * click in the Page types room or the model — and stamps its events with properties.form_sig and
 * form_sig_from = 'history'. From then on the reports read those events the way they read new ones,
 * at report time, so a later correction moves their counts too.
 *
 * Reversible: the events gain two keys and nothing else (rollback removes them); the registry rows are
 * system rows a rollback can delete by sig. Rollups are rebuilt for the site (events_v = -1).
 */

const KEYS = ['form_start', 'form_submit', 'form_abandon'];
const SCRUB = /@|\d{3,}|[0-9a-f]{12,}|^(sk|pk|tok)_/i;

const actionPath = (a: unknown): string => {
  if (typeof a !== 'string' || a === '') return '';
  try { return new URL(a, 'https://x.invalid').pathname.split('/').map((s) => (SCRUB.test(s) ? ':' : s)).join('/'); } catch { return ''; }
};
/** An id or name as words: "FacetFiltersForm", "localization-form--…__footer-country" → facet filters form / localization form footer country. */
const wordsOf = (v: unknown): string[] => (typeof v === 'string'
  ? v.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).map((s) => s.toLowerCase()).filter((s) => s.length > 1 && !SCRUB.test(s))
  : []);
const types = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string').slice(0, 40) : []);

/** The description the stored metadata allows: no field names, no buttons — only what was recorded. */
export function historyDesc(props: Record<string, unknown>): FormDesc {
  return {
    a: actionPath(props.form_action), h: '', m: 'get',
    w: [...new Set([...wordsOf(props.form_id), ...wordsOf(props.form_name)])].slice(0, 6),
    f: types(props.field_types).map((t) => `${/^(email|tel|search)$/.test(t) ? t : 'text'}::`), b: [],
  };
}

/** FNV-1a over the stored shape (never the page or a value): one sig per form, on every page it sits. */
export function historySig(props: Record<string, unknown>): string {
  const key = JSON.stringify(['h', actionPath(props.form_action), props.form_id ?? null, props.form_name ?? null, props.field_count ?? null, types(props.field_types)]);
  let h = 0x811c9dc5;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * What the stored metadata proves, else null. On top of the shared rules: a form of 10 or more fields
 * with no email or phone field, seen only on collection pages, is the theme's collection filters
 * [removed when published: a note that named a real site or a private business detail]
 */
export function historyPurpose(props: Record<string, unknown>, paths: readonly string[]): FormPurpose | null {
  const named = classifyFormByRules(historyDesc(props));
  if (named) return named;
  const t = types(props.field_types);
  const count = typeof props.field_count === 'number' ? props.field_count : Number(props.field_count);
  if (count >= 10 && !t.includes('email') && !t.includes('tel') && paths.length > 0 && paths.every((x) => /^\/collections\//.test(x))) return 'filter';
  return null;
}

export interface HistoryGroup {
  sig: string;
  props: Record<string, unknown>;
  /** Every stored metadata set this sig covers (full action URLs differ while their path is one). */
  members: Record<string, unknown>[];
  events: number;
  paths: string[];
  purpose: FormPurpose | null;
}

/** Every stored form shape on a site that has no fingerprint yet, with its events and pages. */
export async function historyGroups(db: Pick<PgDriver, 'query'>, ws: string): Promise<HistoryGroup[]> {
  const rows = await db.query<{ a: string | null; i: string | null; n: string | null; c: string | null; t: unknown; events: number; paths: string[] }>(
    `select e.properties->>'form_action' a, e.properties->>'form_id' i, e.properties->>'form_name' n, e.properties->>'field_count' c,
            e.properties->'field_types' t, count(*)::int events, (array_agg(distinct coalesce(e.path, '')))[1:50] paths
       from events_v2 e
      where e.workspace_id = $1 and e.event_key = any($2::text[]) and not (e.properties ? 'form_sig')
      group by 1, 2, 3, 4, 5`,
    [ws, KEYS],
  );
  const bySig = new Map<string, HistoryGroup>();
  for (const r of rows) {
    const props: Record<string, unknown> = { form_action: r.a, form_id: r.i, form_name: r.n, field_count: r.c === null ? null : Number(r.c), field_types: r.t };
    const sig = historySig(props);
    const g = bySig.get(sig) ?? { sig, props, members: [], events: 0, paths: [], purpose: null };
    g.members.push(props);
    g.events += r.events;
    g.paths = [...new Set([...g.paths, ...r.paths])].slice(0, 50);
    bySig.set(sig, g);
  }
  for (const g of bySig.values()) g.purpose = historyPurpose(g.props, g.paths);
  return [...bySig.values()];
}

/** Dry run (apply = false) counts; apply registers each form, stamps its events and rebuilds the site's rollups. */
export async function applyFormHistory(db: Pick<PgDriver, 'query'>, ws: string, apply: boolean): Promise<{ apply: boolean; events: number; forms: number; named: number }> {
  const groups = await historyGroups(db, ws);
  const out = { apply, events: groups.reduce((a, g) => a + g.events, 0), forms: groups.length, named: groups.filter((g) => g.purpose).length };
  if (!apply || groups.length === 0) return out;
  for (const g of groups) {
    await recordTagForm(db, ws, g.sig, historyDesc(g.props), g.purpose, { history: true });
    for (const m of g.members) await db.query(
      `update events_v2 e set properties = e.properties || jsonb_build_object('form_sig', $2::text, 'form_sig_from', 'history')
        where e.workspace_id = $1 and e.event_key = any($3::text[]) and not (e.properties ? 'form_sig')
          and (e.properties->>'form_action') is not distinct from $4 and (e.properties->>'form_id') is not distinct from $5
          and (e.properties->>'form_name') is not distinct from $6 and (e.properties->>'field_count') is not distinct from $7
          and (e.properties->'field_types') is not distinct from $8::jsonb`,
      [ws, g.sig, KEYS, m.form_action, m.form_id, m.form_name, m.field_count === null ? null : String(m.field_count),
        m.field_types === null || m.field_types === undefined ? null : JSON.stringify(m.field_types)],
    );
  }
  await db.query(`update rollup_state set events_v = -1 where workspace_id = $1`, [ws]);
  return out;
}
