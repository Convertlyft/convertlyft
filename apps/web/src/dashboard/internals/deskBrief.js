// CVL-942 — a content brief on the desk (owner, 18 Nov: "brief generating … once a Brief is generated it says review
// brief … the rationale behind it, the META TITLE / DESCRIPTION … based on best practice"). Pure: what the brief read
// (/seo/brief, seo-brief-facts.mjs) says, in the owner's words. Every figure is the read's own; a reason whose number is
// missing is left out, never said as zero.
import { DESK, EVIDENCE, SEO_BRIEFS as BW } from '../../../../../packages/db/src/owner-words';
import { fmtNum, lengthOk } from '../seo/room/format';
import { itemLabel } from '../seo/room/screens/BriefDrawer';

const B = DESK.brief;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const count = (n, one, many) => fill(n === 1 ? one : many, { n: fmtNum(n) });

/** Where a brief being made is (the SEO room's own four steps), or what it came to. */
export function briefProgress(b) {
  if (!b) return { state: 'loading' };
  if (b.status === 'none') return { state: 'none' };
  if (b.status === 'queued') return { state: 'working', n: 1, label: BW.stageGoogle };
  if (b.status === 'crawling') return { state: 'working', n: 2, label: BW.stagePages };
  if (b.status === 'failed') return { state: 'failed' };
  if (b.status === 'not-enough-evidence') return { state: 'thin' };
  if (b.suggestionsStatus === 'pending') return { state: 'working', n: 3, label: BW.stageWriting };
  if (b.suggestionsStatus !== 'ready') return { state: 'notWritten' };
  return { state: 'ready', facts: Number(b.factsNeeded ?? b.suggestions?.fillIns ?? 0) };
}

/** How long the top pages run against the owner's page (an Estimate: the count includes menus and footers). */
export function wordsReason(b) {
  const bm = b.benchmark;
  if (!bm?.words) return null;
  return { text: fill(bm.yours != null ? B.whyWords : B.whyWordsNew, { of: bm.words.of, median: fmtNum(bm.words.median), yours: fmtNum(bm.yours) }), from: EVIDENCE.modelled };
}

/** The reasons behind the brief, each with where its number came from (EVIDENCE's words). */
export function briefReasons(b) {
  const out = [];
  const why = b.why;
  if (why?.views != null) out.push({ text: fill(B.whyViews, { views: count(why.views, B.time, B.times), clicks: count(why.clicks ?? 0, B.visit, B.visits) }), from: EVIDENCE.indexedConsole });
  const lead = (b.searches ?? [])[0];
  if (lead?.position != null) out.push({ text: fill(B.whyPosition, { query: lead.query, position: String(lead.position) }), from: EVIDENCE.indexedConsole });
  const words = wordsReason(b);
  if (words) out.push(words);
  const bm = b.benchmark;
  if (bm?.pages) out.push({ text: fill(B.whyQuestions, { n: bm.answerQuestions, of: bm.pages }), from: EVIDENCE.measured });
  for (const c of (b.checklist ?? []).slice(0, 3)) {
    const item = itemLabel(c);
    out.push({ text: fill(b.page ? B.whyGap : B.whyGapNew, { agree: c.agree, of: c.of, item: item.charAt(0).toLowerCase() + item.slice(1) }), from: EVIDENCE.measured });
  }
  return out;
}

const RANGE = { title: [30, 60], meta: [120, 160] };
/** One line's best-practice check: its length and, when outside the range, by how much. */
function lengthCheck(kind, text) {
  const n = String(text ?? '').length;
  const [min, max] = RANGE[kind];
  const fits = lengthOk(kind, text);
  return { text, n, fits, off: fits ? null : n > max ? fill(B.over, { n: n - max, max }) : fill(B.under, { n: min - n, min }) };
}

/** The meta title, meta description and main heading the brief suggests, checked against best practice. */
export function googleChecks(b) {
  const s = b.suggestions ?? {};
  const said = (s.checks ?? []).find((c) => c.check === 'keyword_in_title');
  const hasSearch = said ? said.ok === true : String(s.title ?? '').toLowerCase().includes(String(b.keyword ?? '').toLowerCase());
  return {
    title: s.title ? { ...lengthCheck('title', s.title), hasSearch } : null,
    meta: s.meta ? lengthCheck('meta', s.meta) : null,
    h1: (s.outline ?? [])[0] ?? null,
  };
}
