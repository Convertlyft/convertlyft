// CVL-388 (owner-approved 2026-10-22, after the Site audit drawer fix): a draft with no title is named by what it fixes — "Meta
// description for /demo" — never "Untitled draft". Read-side only (seo-room-reads.mjs readDrafts sends `kind` and
// the `fields` a draft holds); nothing stored changes.
import { pathOf } from '../format';

const FIELD_WORDS = { meta: 'meta description', h1: 'main heading' };

/** @param {{ title?: string, kind?: string, fields?: string[], page?: string | null, sourceRef?: string | null }} d */
export function draftName(d) {
  if (d?.title) return d.title;
  const what = d?.kind !== 'fix' ? '' : (d?.fields ?? []).map((f) => FIELD_WORDS[f]).filter(Boolean).join(' and ');
  const where = d?.page ? pathOf(d.page) : null;
  if (what && where) return `${what[0].toUpperCase()}${what.slice(1)} for ${where}`;
  if (d?.kind === 'brief' && d?.sourceRef) return `Draft for “${d.sourceRef}”`;
  if (where) return `Draft for ${where}`;
  return 'New page draft';
}

/** CVL-482 3.4 (owner Q10): a brief's draft lives in its brief, as the Draft tab. Where an old Drafts link to a draft
 *  (view=drafts&kw=<id>) lands: the brief's Draft tab for a brief draft; null (stay in Drafts) for a fix draft. */
export function draftHome(d) {
  return d?.kind === 'brief' && d?.sourceRef ? { view: 'opportunities', params: { brief: d.sourceRef, tab: 'draft' } } : null;
}
