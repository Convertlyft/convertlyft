// CVL-388 #1178 (owner 2026-10-20): what "Send to Drafts" will and will not do with a brief's words. Split out of
// seo-room-actions.mjs to keep it under the 500-line ceiling every seo-*.mjs holds (seo-money-boundary.test.ts).

/* [removed when published: a note that named a real site or a private business detail]
 *  brief"): said, with the way out, instead of a silent half-draft. Null when the brief can become a draft. */
export function noTitleRefusal(s) {
  const h1 = String((s?.outline ?? [])[0] ?? '').trim();
  if (String(s?.title ?? '').trim() && h1 && !/\[Fill in:/i.test(h1) && !/\[Fill in:/i.test(String(s.title))) return null;
  return { _status: 409, error: 'no_title', reason: 'This brief has no page title yet. Press Try again on it to write it again.' };
}

/** A title or H1 already on the draft (typed by the owner, or an earlier send) is never replaced; only an empty one
 *  or a "[Fill in…]" slot is filled. One `col = case …` for the draft upsert's ON CONFLICT. */
export const keepOwn = (col) => `${col} = case when coalesce(seo_drafts.${col}, '') = '' or seo_drafts.${col} like '[Fill in:%' then excluded.${col} else seo_drafts.${col} end`;

// CVL-482 2.2 (rework of #1297): the whole draft can be edited. What the owner changed is kept in
// seo_drafts.owner_edited (0473) and a re-send never replaces it; the claim check runs again on every Save.
export const EDITABLE = Object.freeze(['title', 'meta', 'h1', 'outline', 'body', 'faq']);

/** A field the owner changed in the editor (seo_drafts.owner_edited) is never replaced by a re-send. Deploy gate: 0473. */
export const keepEdited = (col) => `${col} = case when '${col}' = any(seo_drafts.owner_edited) then seo_drafts.${col} else excluded.${col} end`;

const TEXT_MAX = { title: 120, meta: 320, h1: 200 };
const clip = (v, n) => String(v ?? '').slice(0, n);
const objs = (a, n) => (Array.isArray(a) ? a.filter((x) => x && typeof x === 'object').slice(0, n) : null);

/** What the editor may save, cut to the column limits; a field absent or of the wrong shape is left out. */
export function draftFields(body) {
  const out = {};
  for (const [k, max] of Object.entries(TEXT_MAX)) if (typeof body?.[k] === 'string') out[k] = body[k].slice(0, max);
  if (Array.isArray(body?.outline)) out.outline = body.outline.map(String).slice(0, 40);
  const sections = objs(body?.body, 40);
  if (sections) out.body = sections.map((s) => ({ heading: clip(s.heading, 200), text: clip(s.text, 4000) }));
  const faq = objs(body?.faq, 20);
  if (faq) out.faq = faq.map((f) => ({ q: clip(f.q, 300), a: clip(f.a, 2000) }));
  return out;
}

/**
 * draft-save, in ONE statement: writes the fields sent (the editor sends only those it changed, so a stale editor never
 * puts back what another save wrote); each sent field whose words differ from the row's joins owner_edited inside the
 * UPDATE itself (a Save that changes nothing marks nothing; no read-modify-write). `undo: true` with `ownerEdited` puts
 * the list back as it was (the toast's Undo sends the `before` this answered: the sent fields' old words only). The
 * stored claim check is cleared (it spoke of the old words); draft-recheck runs it again, so Save never waits on the
 * crawler. Answers { ok, ownerEdited, recheck: null, before }.
 * Deploy gate: owner_edited and recheck are migration 0473.
 */
export async function saveDraft(q, ws, body) {
  const f = draftFields(body);
  const keys = Object.keys(f);
  if (keys.length === 0) return { _status: 400, error: 'bad_request', reason: 'nothing to save' };
  const params = [ws, String(body.draftId ?? '')];
  const arg = (v) => { params.push(v); return `$${params.length}`; };
  const vals = Object.fromEntries(keys.map((k) => [k, k in TEXT_MAX ? arg(f[k]) : `${arg(JSON.stringify(f[k]))}::jsonb`]));
  const edited = body.undo === true && Array.isArray(body.ownerEdited)
    ? `${arg(body.ownerEdited.filter((k) => EDITABLE.includes(k)))}::text[]`
    : `array(select distinct e from unnest(o.owner_edited || array_remove(array[${keys.map((k) => `case when o.${k} is distinct from ${vals[k]} then '${k}' end`).join(', ')}]::text[], null)) as e order by e)`;
  const [r] = await q(`update seo_drafts s set ${keys.map((k) => `${k} = ${vals[k]}`).join(', ')}, owner_edited = ${edited}, recheck = null, updated_at = now()
                         from (select id, ${EDITABLE.join(', ')}, owner_edited from seo_drafts where workspace_id = $1 and id::text = $2 for update) o
                        where s.id = o.id
                    returning s.owner_edited as now_edited, o.owner_edited as was_edited, ${keys.map((k) => `o.${k} as was_${k}`).join(', ')}`, params);
  if (!r) return { _status: 404, error: 'not_found' };
  const was = draftFields(Object.fromEntries(keys.map((k) => [k, r[`was_${k}`] ?? (k in TEXT_MAX ? '' : [])])));
  return { ok: true, ownerEdited: r.now_edited ?? [], recheck: null, before: { ...was, ownerEdited: r.was_edited ?? [] } };
}
