// The crawler's per-run facts the poll keeps on a run's summary, each read from its own answer and nothing guessed:
// S43's pace, S45's unchanged pages, S32's duplicate fixes. Split out of seo-audit-poll.mjs (500-line cap).

/** CVL-461 S43 — the crawler's pace for the run, two fields and nothing else, or null. */
export function paceOf(analysis) {
  const p = analysis?.crawlHealth?.pace;
  if (!p || (p.mode !== 'adaptive' && p.mode !== 'fixed')) return null;
  return { mode: p.mode, verifiedOwner: p.verifiedOwner === true };
}

/** CVL-461 S45 — the crawler's 304s, counts only: { pages (reused + read in full the same), checkedInFull, distrusted }, or null. */
export function unchangedOf(analysis) {
  const c = analysis?.crawlHealth?.conditionalFetch;
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  if (!c || n(c.reused) === null || n(c.verified) === null) return null;
  return { pages: c.reused + c.verified, checkedInFull: c.verified, distrusted: (n(c.distrustedHosts) ?? 0) > 0 };
}

/** At most this many fixes, and this many addresses each, are kept on a summary (the crawler keeps them all). */
export const DUPLICATE_FIXES_KEPT = 50;
export const DUPLICATE_MEMBERS_KEPT = 20;

const httpUrl = (v) => { try { const u = new URL(String(v)); return (u.protocol === 'http:' || u.protocol === 'https:') && String(v).length <= 2048 ? String(v) : null; } catch { return null; } };

/**
 * CVL-461 S32 — the crawler's duplicate fixes (status.duplicateFixes, SPIDER_JEV_DUPLICATES): each group of addresses
 * that is one page, with the address to point the rest at when known. A group the crawler found to be different pages
 * folds away; an unsettled one is kept as "one page, main not known" only when the crawler said so — never guessed.
 * { fixes: [{ members, more, main, by }], total }, or null when the crawler sent none.
 */
export function duplicateFixesOf(status) {
  const d = status?.duplicateFixes;
  if (!d || !Array.isArray(d.fixes)) return null;
  const fixes = [];
  for (const f of d.fixes) {
    if (f?.answer === 'different' || (f?.by !== 'address' && f?.by !== 'reader')) continue;
    const members = (Array.isArray(f.members) ? f.members : []).map(httpUrl).filter(Boolean);
    if (members.length < 2) continue;
    fixes.push({ members: members.slice(0, DUPLICATE_MEMBERS_KEPT), more: Math.max(0, members.length - DUPLICATE_MEMBERS_KEPT),
      main: httpUrl(f.main), by: f.by });
  }
  return { fixes: fixes.slice(0, DUPLICATE_FIXES_KEPT), total: fixes.length };
}
