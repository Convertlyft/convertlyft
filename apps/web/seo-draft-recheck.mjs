// CVL-482 2.2 (rework of #1297): the claim check runs again when the owner saves a draft.
// The draft's words are the owner's now, so the check NEVER rewrites them: it reads the saved title, meta
// description, body and FAQ through the same gate the brief's writer passed (seo-draft-gate.mjs gateDraft), against
// the same source (the site's own crawled pages and its seo_site_context, seo-flow-brief-extras.mjs source()) and the
// same names (gateContext), and lists each line the site's own pages never back up, with why. The draft view shows
// the list; seo_drafts.recheck (0473) keeps the latest one.
import { GATE_REASON, gateDraft } from './seo-draft-gate.mjs';
import { createBriefExtras } from './seo-flow-brief-extras.mjs';
import { spiderPageText, spiderRowsPage } from './seo-spider-client.mjs';

/** The gate's field ("body[2].heading", "faq[0].a") as the editor's ("body", "faq"). */
const FIELD_OF = (f) => String(f).replace(/\[.*$/, '');

/**
 * Pure: the gate's verdict on a saved draft as lines to check, never a rewrite. `fields` is { title, meta, h1, body,
 * faq } as saved. A "[Fill in: …]" slot left in the text is a gap the owner still has to fill, not a claim.
 * @returns {{ field: string, text: string, reason: string }[]}
 */
export function recheckLines(fields, source, { keyword = '', names = [], siteType = null, brand = null } = {}) {
  const h1 = String(fields.h1 ?? '').trim();
  const g = gateDraft({ title: fields.title ?? '', meta: fields.meta ?? '', outline: h1 ? [h1] : undefined, body: fields.body ?? [], faq: fields.faq ?? [] },
    source, { keyword, names, siteType, brand }).gate;
  const lines = [
    ...g.blanked.map((b) => ({ field: FIELD_OF(b.field), text: b.original, kind: b.kind })),
    ...g.dropped.map((d) => ({ field: FIELD_OF(d.field), text: d.text, kind: d.kind })),
  ].filter((l) => l.kind !== 'slot' && String(l.text ?? '').trim());
  const seen = new Set();
  return lines.filter((l) => !seen.has(`${l.field}:${l.text}`) && seen.add(`${l.field}:${l.text}`))
    .map((l) => ({ field: l.field, text: l.text, reason: GATE_REASON[l.kind] ?? GATE_REASON.claim }));
}

/**
 * The source and names the brief's writer used, for one draft: its brief (a brief draft) or its page (a fix draft).
 * `deps` = { q, env, spider }; spider defaults to the crawler client (tests pass their own).
 */
export async function recheckContext({ q, env = process.env, spider = {} }, ws, draft) {
  const extras = createBriefExtras({ q, env, spider: { spiderPageText, spiderRowsPage, ...spider } });
  const [b] = draft.source_kind === 'brief'
    ? await q(`select keyword, page_url, own_facts, top_urls from seo_briefs where workspace_id = $1 and keyword = $2
                order by generated_at desc nulls last limit 1`, [ws, draft.source_ref])
    : [];
  const brief = b ?? { keyword: '', page_url: draft.page_url ?? null, own_facts: null, top_urls: [] };
  const [ctx] = await q(`select overview, market, goal, positioning, writing, rivals, city, brand_terms from seo_site_context where workspace_id = $1`, [ws]);
  const pages = await extras.ownPages(ws); // CVL-724: the legal pages' names, as the brief's writer had them
  const [source, { siteType, names, brand }] = await Promise.all([extras.source(ws, brief, ctx, pages), extras.gateContext(ws, brief, pages)]);
  return { source, keyword: brief.keyword ?? '', siteType, names, brand };
}

/**
 * draft-recheck (CVL-482 2.2 review 10): the claim check over the draft as saved, on its own call after Save, so Save
 * answers at once and the view shows the check as pending until this lands. Stored in seo_drafts.recheck only when
 * the draft is still the one read (updated_at), so a slow check never lands beside newer words. A check that could
 * not run answers recheck null and stores nothing (no stale verdict). `deps` = { env, spider }.
 * Deploy gate: recheck is migration 0473.
 */
export async function recheckDraft(q, ws, body, deps = {}) {
  const id = String(body?.draftId ?? '');
  const [d] = await q(`select title, meta, h1, body, faq, source_kind, source_ref, page_url, updated_at from seo_drafts where workspace_id = $1 and id::text = $2`, [ws, id]);
  if (!d) return { _status: 404, error: 'not_found' };
  const lines = await recheckContext({ q, ...deps }, ws, d).then((c) => recheckLines(d, c.source, c)).catch(() => null);
  if (!lines) return { ok: true, recheck: null };
  const recheck = { at: new Date().toISOString(), lines };
  await q(`update seo_drafts set recheck = $3 where workspace_id = $1 and id::text = $2 and updated_at = $4`, [ws, id, JSON.stringify(recheck), d.updated_at]);
  return { ok: true, recheck };
}
