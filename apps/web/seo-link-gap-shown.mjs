// CVL-621 #3 — WHICH LINK-GAP SITES ARE SHOWN, one rule for the SEO room and the MCP read (moved whole from
// Backlinks.jsx, PRD story 59): only sites linking to the rivals the room USES, never one the spam score marks above
// the data source's low band, and never one with NEITHER a spam score NOR a rank (walkthrough 2026-10-08: those were
// link-shortener spam). cvl_seo_backlinks used to hand an agent every stored row, spam networks included, while the
// room hid them: it now reads through gapRows / gapHidden too, and says how many were hidden and why.

/** The top of the data source's documented "low" spam band (link-gap-view.js header). */
export const LOW_SPAM_MAX = 30;

const host = (d) => String(d ?? '').toLowerCase().replace(/^www\./, '');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const gapFate = (g) => (isNum(g.spam) && g.spam > LOW_SPAM_MAX ? 'spam' : !isNum(g.spam) && !isNum(g.rank) ? 'unvouched' : 'kept');
const onUsed = (linkGaps, used) => {
  const usedSet = new Set((used ?? []).map(host));
  return (linkGaps ?? [])
    .map((g) => ({ ...g, linksTo: (Array.isArray(g.linksTo) ? g.linksTo : []).map(host).filter((d) => usedSet.has(d)) }))
    .filter((g) => g.linksTo.length > 0);
};

/** The sites shown: linking to a used rival, scored in the low band or ranked. */
export function gapRows(linkGaps, used) {
  return onUsed(linkGaps, used).filter((g) => gapFate(g) === 'kept');
}

/** How many sites linking to the used competitors were hidden, by reason. */
export function gapHidden(linkGaps, used) {
  const out = { unvouched: 0, spam: 0 };
  for (const g of onUsed(linkGaps, used)) if (gapFate(g) !== 'kept') out[gapFate(g)]++;
  return out;
}
