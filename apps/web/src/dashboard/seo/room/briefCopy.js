// CVL-388 S26 (grill Q26): the brief as one hand-off for a writer or an agency — plain text and the same as HTML
// (a document editor keeps the headings and lists). Built only from what the drawer shows; nothing new is claimed.

/** A slot only the owner can fill (seo-draft-gate.mjs FILL_RE). */
export const FILL_SLOT_RE = /\[Fill in: [^\]]*\]/g;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n = (v) => Number(v ?? 0).toLocaleString('en-US');
const chars = (t) => `${t.length} ${t.length === 1 ? 'character' : 'characters'}`;
const pathOf = (u) => { try { return new URL(u).pathname || '/'; } catch { return String(u ?? ''); } };

/** The brief's sections as [heading, lines[]], in the drawer's order; an empty section is left out. */
export function briefSections(b, labels, resultWord = 'results', itemLabel = (c) => c.item) {
  const s = b.suggestions ?? {};
  const why = b.why;
  const bm = b.benchmark;
  const out = [];
  if (why) {
    out.push([labels.whyThisPage, [
      why.views == null ? labels.noSearchConsole : `Google showed it ${n(why.views)} times in 28 days and sent ${n(why.clicks)} visits.`,
      `${n(why.rate.results)} of ${n(why.rate.visits)} visits ${why.rate.estimated ? 'to the site' : 'to this page'} became ${resultWord} (56 days).`,
    ]]);
  }
  if ((b.searches ?? []).length) {
    out.push([labels.searchesThisPage, [
      ...b.searches.map((x) => `${x.query} — ${n(x.impressions)} views${x.position != null ? `, at ${x.position}` : ''}${x.keep ? ` (${labels.keep})` : ''}`),
      // R-S24-D01: beside the page's own Google numbers, say why the listed searches add up to less.
      ...(why && why.views != null ? [labels.privateSearches] : []),
    ]]);
  }
  if (bm) {
    out.push([labels.topPagesDo, [
      ...(bm.words ? [`Median ${n(bm.words.median)} words (${n(bm.words.min)}–${n(bm.words.max)}, ${bm.words.of} pages) — ${labels.wordsEstimate}.`] : []),
      `${bm.searchInTitle} of ${bm.pages} name “${b.keyword}” in their title.`,
      `${bm.answerQuestions} of ${bm.pages} answer questions.`,
    ]]);
  }
  if ((b.checklist ?? []).length) out.push(["What top pages do that you don't", b.checklist.map((c) => `${itemLabel(c)} (${c.agree} of ${c.of} pages)`)]);
  const titles = [...new Set([...(s.titleOptions ?? []), ...(s.title ? [s.title] : [])])];
  const metas = [...new Set([...(s.metaOptions ?? []), ...(s.meta ? [s.meta] : [])])];
  if (titles.length) out.push([labels.titleOptions, titles.map((t) => `${t} (${chars(t)})`)]);
  if (metas.length) out.push([labels.metaOptions, metas.map((t) => `${t} (${chars(t)})`)]);
  if ((s.outline ?? []).length) out.push(['Outline', s.outline.map((h, i) => (i === 0 ? `H1: ${h}` : `H2: ${h}`))]);
  return out;
}

/** { text, html } for the clipboard. */
export function briefCopy(b, labels, resultWord, itemLabel) {
  const head = `${b.keyword} · ${b.page ? pathOf(b.page) : 'a new page'}`;
  const sections = briefSections(b, labels, resultWord, itemLabel);
  return {
    text: [head, '', ...sections.flatMap(([h, lines]) => [h, ...lines.map((l) => `- ${l}`), ''])].join('\n').trimEnd(),
    html: `<h2>${esc(head)}</h2>${sections.map(([h, lines]) => `<h3>${esc(h)}</h3><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`).join('')}`,
  };
}

/** Both forms on the clipboard where the browser takes them; plain text elsewhere. */
export async function writeBrief({ text, html }, nav = globalThis.navigator, Item = globalThis.ClipboardItem) {
  if (Item && nav?.clipboard?.write) {
    try {
      await nav.clipboard.write([new Item({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
      return;
    } catch {
      // A browser that refuses rich text still takes plain text.
    }
  }
  await nav.clipboard.writeText(text);
}
