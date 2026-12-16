// CVL-482 3.4 (owner Q10, Q13, 2026-10-24): ONE Content briefs list with stages. Every stage is derived at READ time
// from what is stored (no status column):
//   To review         the brief is ready (status and suggestions), with no draft
//   Writing           the brief is being made (queued, reading Google or pages, writing its suggestions), or its draft
//                     is a draft (status 'draft')
//   Ready to publish  its draft is ready (status 'ready'); "N facts needed" while [Fill in: …] slots remain
//   Live              published (the draft's status, or the brief's done_at, #1461) and Google is being measured
//   Worked / Got worse / No clear change   Slice 2's verdict (seo-brief-live.mjs workedOf), 28 days after Confirmed live
// An item with no brief (or one that did not finish) is an idea: free until somebody picks it, no stage.
// "Your turn" = To review + Ready to publish: the badge, at most YOUR_TURN shown. "Not for us" is the existing
// seo_opportunities.acted = 'off-target' (never suggested again); "Later" is later_until (0479), back early when the
// item's data changes. Unopened for OLDER_DAYS → "Older", never deleted.

/** The most "your turn" items the list shows and the badge counts (owner Q10). */
export const YOUR_TURN = 5;
/** Untouched this many days → Older (owner Q10). */
export const OLDER_DAYS = 30;
/** The five segments of a row's stage bar, in order. The verdicts share the last one. */
export const STAGES = ['to_review', 'writing', 'ready_to_publish', 'live', 'worked'];
const VERDICTS = { worked: 'worked', worse: 'got_worse', no_change: 'no_clear_change' };
const VERDICT_STAGES = Object.values(VERDICTS);
const DAY = 86_400_000;

/**
 * Pure: an item's stage from its brief (seo_briefs row: status, suggestions_status), its draft (seo_drafts row:
 * status), whether it is done (the opportunity acted 'done' or the brief's done_at) and Worked (workedOf's answer).
 * null = an idea.
 * @param {{ brief?: Record<string, any> | null, draft?: Record<string, any> | null, done?: boolean, worked?: { state?: string } | null }} [input]
 */
export function stageOf({ brief = null, draft = null, done = false, worked = null } = {}) {
  if (draft?.status === 'published' || done || brief?.done_at) return VERDICTS[worked?.state] ?? 'live';
  if (draft?.status === 'ready') return 'ready_to_publish';
  if (draft) return 'writing';
  if (!brief?.status) return null;
  if (brief.status === 'ready' && brief.suggestions_status === 'ready') return 'to_review';
  if (brief.status === 'failed' || brief.suggestions_status === 'failed' || brief.status === 'not-enough-evidence') return null;
  return 'writing';
}

/** Review d: Worked states with no Google numbers to judge by — the row says why (BriefsList), never "nothing to do". */
export const UNMEASURED = ['no_search_console', 'no_before'];
/** The owner has something to do: review the brief, or publish the draft. */
export const isYourTurn = (stage) => stage === 'to_review' || stage === 'ready_to_publish';
/** The lit segment of the stage bar (0–4), -1 for an idea. */
export const segmentOf = (stage) => (stage == null ? -1 : VERDICT_STAGES.includes(stage) ? 4 : STAGES.indexOf(stage));
/** Live or a verdict: published. */
export const isPublished = (stage) => stage === 'live' || VERDICT_STAGES.includes(stage);

const FILL_SLOT = /\[Fill in: [^\]]*\]/g;
/** The [Fill in: …] slots left in a draft: the facts only the owner can give. */
export function factsNeeded(draft) {
  if (!draft) return 0;
  const parts = [draft.title, draft.meta, draft.h1,
    ...(Array.isArray(draft.body) ? draft.body.map((b) => b?.text) : []), ...(Array.isArray(draft.faq) ? draft.faq.map((f) => f?.a) : [])];
  return parts.reduce((n, t) => n + (String(t ?? '').match(FILL_SLOT)?.length ?? 0), 0);
}

const utcDay = (t) => new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
/** "Later"'s named dates (UTC days, as every SEO date): the start of tomorrow, of the same day next week, and of the
 *  same day next month. Each is shown with its real date. */
export function laterDates(now = new Date()) {
  const d = utcDay(now);
  const add = (days, months = 0) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, d.getUTCDate() + days));
  return { day: add(1), week: add(7), month: add(0, 1) };
}

/** The day a Later press asks for: a named date, or a day (YYYY-MM-DD) from tomorrow to a year ahead; null otherwise. */
export function laterUntil(when, now = new Date()) {
  const named = laterDates(now)[when];
  if (named) return named;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(when ?? ''))) return null;
  const t = new Date(`${when}T00:00:00Z`);
  const from = laterDates(now).day;
  return Number.isNaN(t.getTime()) || t < from || t.getTime() > from.getTime() + 366 * DAY ? null : t;
}

/**
 * Pure: an item put off with Later is out of the list until its day — unless its data changed after the press: a
 * crawl read ITS page after it (`pageReadAt`, the page's own last read; a crawl of another page says nothing about
 * this one). A real ranking move clears later_until itself (saveOpportunities).
 */
export function laterHidden(opp, pageReadAt, now = new Date()) {
  if (!opp?.later_until || new Date(opp.later_until) <= now) return false;
  return !(opp.page_url && pageReadAt && opp.later_at && new Date(pageReadAt) > new Date(opp.later_at));
}

/** Untouched for OLDER_DAYS: the newest of the brief's ready day, its last opening and its draft's last edit. A brief
 *  being made is never older. */
export function isOlder({ brief = null, draft = null }, now = new Date()) {
  const last = Math.max(...[brief?.generated_at, brief?.opened_at, draft?.updated_at].map((t) => (t ? new Date(t).getTime() : 0)));
  return last > 0 && now.getTime() - last > OLDER_DAYS * DAY;
}

/** Owner Q13: automatic briefs this month stay within half the month's allowance, rounded up (Free: 3 of 5). */
export const autoCap = (limit) => (limit == null ? Infinity : Math.ceil(Number(limit) / 2));

/**
 * Pure (owner Q10, Q13): how many new briefs the chain may write now — only into a free "your turn" place (one being
 * made will take one), and only while this month's automatic briefs stay within autoCap.
 * @param {{ yourTurn?: number, building?: number, autoUsed?: number, limit?: number | null }} p
 */
export function autoSlots({ yourTurn = 0, building = 0, autoUsed = 0, limit = null }) {
  return Math.max(0, Math.min(YOUR_TURN - yourTurn - building, autoCap(limit) - autoUsed));
}

/** The opportunity presses of the list's "⋯" menu (room action opportunity-act; MCP cvl_seo_opportunity_set). */
export const MARKS = ['not-for-us', 'later', 'show-again'];

/**
 * Not for us → acted 'off-target' (never suggested again: not listed, never briefed by the chain); Later → later_until
 * (`until`: day — the next one — week, month, or a date); Show again → both undone (Not for us back to suggested, Later cleared). A
 * row done or tracked is never marked. Answers { ok, keyword, until } or a refusal.
 */
export async function markOpportunity(q, ws, loc, keyword, mark, body = {}, now = new Date()) {
  let until = null;
  if (mark === 'later') {
    until = laterUntil(body.until ?? 'day', now);
    if (!until) return { _status: 400, error: 'bad_request', reason: 'Say when: day (the next day), week, month, or a date (YYYY-MM-DD) up to a year ahead.' };
  }
  const set = mark === 'not-for-us' ? `acted = 'off-target', acted_at = now(), later_until = null, later_at = null`
    : mark === 'later' ? `later_until = $4::timestamptz, later_at = now()`
      : `acted = case when acted = 'off-target' then null else acted end, acted_at = case when acted = 'off-target' then null else acted_at end, later_until = null, later_at = null`;
  const rows = await q(`update seo_opportunities set ${set} where workspace_id = $1 and location_code = $2 and keyword = $3
                          and coalesce(acted, '') not in ('done', 'track') and action in ('improve', 'create') returning keyword`,
  mark === 'later' ? [ws, loc, keyword, until.toISOString()] : [ws, loc, keyword]);
  if (!rows.length) return { _status: 404, error: 'not_found', reason: 'There is no open content brief idea for this search in this market.' };
  return { ok: true, keyword, until: until ? until.toISOString() : null };
}
