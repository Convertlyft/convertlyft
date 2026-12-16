/**
 * CVL-583 v6 — one review, from the reads to the page spec: the facts (facts*.ts), the writer's words part by part
 * (writer.ts), every sentence checked (verify.ts) with one rewrite for what failed, page 1 and the plan in the order
 * planning-improvements sets, the charts drawn from the facts' own answers, and the two appendices: every skill and
 * whether it applied, every read and what it held. A review that ends without three checked numbers on page 1 or a
 * single checked plan row is refused (ReviewNotVerified): it is never printed, never sent.
 */
import { TOOLS } from '../../../apps/mcp-server/lib/catalogue';
import { SHELL } from '../../../packages/db/src/owner-words';
import { FactBook, answerRows, daysWords, type Part } from './facts';
import { partA, partB } from './facts-ab';
import { partC, partD } from './facts-cd';
import { partE } from './facts-e';
import { signals } from './signals';
import { DOOR_READS, NOT_CALLED, PAGE1_READS, type Gathered } from './reads';
import { SKILL_NOTES } from './skill-notes';
import { Verifier, type Refusal } from './verify';
import { editDraft } from './editor';
import { writePart, writePlan, writeWeekly, type Call, type PartDraft, type PlanDraft, type WriterInput } from './writer';
import { columnsSvg, funnelSvg, pairsCompact, trendSvg } from './charts';
import type { Block, Item, PlanRow, SpecPage, V6Spec } from './html';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** A review that did not pass its checks: never printed or sent. `calls`: the writer calls it made (0 at pre-flight). */
export class ReviewNotVerified extends Error {
  /** `tooLarge` (CVL-933): page 1 short because one of its reads was refused window_too_large (too much data).
   *  `noSearchNoGoal` (CVL-939): page 1 short with no Search Console, no funnel and no visits by device to fall back on. */
  constructor(message: string, readonly refused: Refusal[] = [], readonly calls = 0, readonly tooLarge = false, readonly noSearchNoGoal = false) { super(message); }
}
/**
 * The most model calls one review may make (owner, 30 Oct: no platform cap; each workspace's REVIEW_CAP bounds the
 * reviews). A monthly is 5 parts + the plan, one rewrite each when a part or page 1 comes back empty or thin, and two
 * retries for a reply that is not JSON, and the editor once per first draft (editor.ts): 6 + 6 + 2 + 6. A weekly is 2
 * calls, 2 rewrites, 2 retries and 2 editor calls.
 */
export const MAX_CALLS = { monthly: 20, weekly: 8 } as const;
export interface Composed { spec: V6Spec; checked: number; refused: Refusal[]; calls: number }

const NAMES: Record<Part, string> = { a: 'Can we trust the numbers?', b: 'Who came, and from where', c: 'What they did, and where results came from', d: 'Where they struggled', e: 'Will people find you' };
const ITEM_KEYS = ['title', 'seen', 'compared', 'why', 'worth.sentence', 'fix.step', 'check'];
const STEP: Record<string, string> = { visit: 'Visits', pageview: 'Saw a page', add_to_cart: 'Added to cart', checkout_start: 'Started checkout', payment_info: 'Entered payment', purchase: 'Bought', sign_up: 'Signed up', lead: 'Enquired', form_submit: 'Sent a form' };
const DEVICE: Record<string, string> = { desktop: SHELL.computers, phone: SHELL.phones, mobile: SHELL.phones, tablet: 'Tablets', unrecorded: 'Device not recorded' };

/* [removed when published: a note that named a real site or a private business detail] */
const MONEY = /(?:AED|USD|EUR|GBP|SAR|\$|€|£)\s?\d|\d[\d.,]*\s?(?:AED|USD|EUR|GBP|SAR)\b/;
/** A worth sentence that says it is measured ("This is measured: …"). */
const SAYS_MEASURED = /^\s*measured\b|\b(?:is|are|was|were|been)\s+measured\b(?!\s+by\s+(?:no|nothing))/i;
/**
 * "Measured" worth is money the checked sentence prints (Orch r2 #6; every number in it is bound to a fact); anything
 * else is said as not measured, and a sentence under a Not-measured chip that says it is measured (Orch r3 a) is
 * replaced by just that: "Not measured."
 */
const honest = <T extends { worth?: { kind?: string; sentence?: string } }>(x: T): T => {
  if (!x?.worth || (x.worth.kind === 'measured' && MONEY.test(String(x.worth.sentence ?? '')))) return x;
  return { ...x, worth: { kind: 'not_measured', sentence: SAYS_MEASURED.test(String(x.worth.sentence ?? '')) ? 'Not measured.' : x.worth.sentence } };
};
/**
 * Advice that needs a reading no fact here holds (Orch r3): a step on a form's fields or a guest checkout needs a form
 * read; a step on speed needs a speed read or a failed file. Checked on an item's fix and a plan row's change.
 */
const NEEDS: Array<[RegExp, RegExp]> = [
  [/\b(?:required|form|checkout) fields?\b|\bguest (?:checkout|path)\b|\bfewer fields\b/i, /^(?:form\d|sig_form)/],
  [/\b(?:page speed|load(?:s|ing)? faster|lazy[- ]load|speed up)\b/i, /^(?:speed\d|sig_slow|err\d|sig_error)/],
  // Layout needs a reading of the layout: a recorded moment, repeated or dead clicks, or how far people scroll (Orch r4 #1).
  [/\b(?:move|place|put|make|show)\b[^.]{0,50}\b(?:higher|lower down|above the fold|first screen|full[- ]width|bigger|larger|sticky)\b|\bmove (?:the|it|them)\b[^.]{0,60}\b(?:to the top|up|above|below|higher|first)\b|\babove the fold\b|\bfull[- ]width\b|\breorder\b|\blayout\b/i, /^(?:moment|rage|dead|att\d|sig_cart_unanswered|cart_unanswered)/],
  // A picture that did not load with no HTTP error status is mostly the visitor's connection (CVL-620): never "replace it".
  [/\b(?:replace|compress|re-?upload|re-?serve|restore|fix)\b[^.]*\b(?:images?|pictures?|photos?|\w[\w-]*\.(?:jpe?g|png|webp|gif|svg|avif))\b/i, /^err\d+_status$/],
];
const unsupported = (text: string, ids: string[]) => NEEDS.some(([advice, evidence]) => advice.test(text) && !ids.some((id) => evidence.test(id)));
/**
 * The words a model field may hold, each from its fixed list: anything else is never printed (Orch review #1802: a
 * value goes into the page's markup, and "1–2 hours" is not a size).
 */
const LISTS = {
  stage: ['measurement', 'repair', 'leak', 'supply'], who: ['owner', 'developer', 'marketer'], size: ['small', 'medium', 'large'],
  status: ['ok', 'attention', 'broken', 'not_measured'], applied: ['Yes', 'Yes, partly', 'No'],
} as const;
const onList = (list: keyof typeof LISTS, x: unknown) => (LISTS[list] as readonly string[]).includes(String(x));
/** An error the reads saw as a file that failed to load with no HTTP error status (CVL-620): never a repair. */
const connectionOnly = (book: FactBook, id: string) => {
  const i = /^err(\d+)_/.exec(id)?.[1];
  const issue = i === undefined ? null : answerRows(book.g, 'issues_w', 'issues')[Number(i)];
  return !!issue && issue.kind === 'resource' && !(Number(issue.http_status) >= 400);
};
/** Why a checked item or plan row may not print, or null: a word off its list, advice no read supports, a repair of a load failure. */
function unfit(v: Verifier, o: Record<string, any>, fields: Array<[keyof typeof LISTS, unknown]>): string | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [list, x] of fields) if (!onList(list, x)) return `"${String(x).slice(0, 30)}" is not a ${list} the review knows`;
  const ids = printedBy(v, o);
  // Each field on its own (". " between), so no pattern reads across two of them, and never a key.
  const words = (x: unknown): string[] => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(words) : []);
  if (unsupported(words(o).join('. '), ids)) return 'advice no read here supports';
  if (o.stage === 'repair' && ids.some((id) => connectionOnly(v.book, id))) return 'a file that failed to load with no error status is not a repair (CVL-620)';
  return null;
}

/** The facts a checked object's sentences printed. */
const printedBy = (v: Verifier, o: unknown): string[] => [...JSON.stringify(o ?? {}).matchAll(/"((?:[^"\\]|\\.)*)"/g)].flatMap((m) => v.idsOf.get(JSON.parse(`"${m[1]}"`)) ?? []);
/** A WHY that prints only what WHAT WE SAW printed, with few words of its own, gives no cause and says so (Orch r2 #7). */
const withCause = (v: Verifier, it: Item): Item => {
  const why = v.idsOf.get(it.why) ?? []; const seen = v.idsOf.get(it.seen) ?? [];
  const own = why.reduce((t, id) => t.split(v.book.get(id)!.display).join(' '), it.why).replace(/\blinked to\b/gi, ' ').replace(/[\d.,%]+/g, ' ').match(/[a-z]{3,}/gi) ?? [];
  return why.length && why.every((id) => seen.includes(id)) && own.length < 4 ? { ...it, why: 'The cause is not shown in the data.' } : it;
};

/** A sentence starts with a capital, whichever fact or word begins it. */
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A part's pages with every sentence checked; a failed item, check or bullet is left out, and listed. */
function checkPart(v: Verifier, part: Part, draft: PartDraft, orig?: PartDraft): SpecPage[] {
  const pages: SpecPage[] = [];
  for (const [pi, pg] of (draft.pages ?? []).slice(0, 3).entries()) {
    // `og`: the writer's own words where the editor rewrote them (editor.ts); each sentence falls back to them.
    const og = orig?.pages?.[pi] as Any | undefined;
    let title = v.best(`${part}.p${pi}.title`, pg.title, og?.title); const eyebrow = v.sentence(`${part}.p${pi}.eyebrow`, pg.eyebrow);
    if (title && unsupported(title, v.idsOf.get(title) ?? [])) { v.refused.push({ where: `${part}.p${pi}.title`, sentence: title, why: 'advice no read here supports' }); title = null; }
    const blocks: Block[] = [];
    for (const [bi, b] of ((pg.blocks ?? []) as Any[]).entries()) {
      const at = `${part}.p${pi}.b${bi}`; const ob = og?.blocks?.[bi] as Any | undefined;
      // A checked item: its worth honest, its cause said or said missing; one whose fix rests on a reading nothing here
      // holds is left out (its refusal says why).
      const after = (it: Item | null, at2: string): Item | null => {
        if (!it) return null;
        const why = unfit(v, it, [['stage', it.stage], ['who', it.fix?.who], ['size', it.fix?.size]]);
        if (why) { v.refused.push({ where: at2, sentence: String(it.title), why }); return null; }
        return withCause(v, honest(it));
      };
      if (b.type === 'items') {
        // A not-measured item whose reason fails prints its worth as just that: "Not measured." (the rest still checked).
        const items = (b.items ?? []).slice(0, 2).map((it: Item, ii: number) => after(v.fill(`${at}.i${ii}`, it, ITEM_KEYS, ob?.items?.[ii])
          ?? (it?.worth?.kind === 'not_measured' && v.refused.at(-1)?.where.startsWith(`${at}.i${ii}.worth.sentence`) ? v.fill(`${at}.i${ii}`, { ...it, worth: { kind: 'not_measured', sentence: 'Not measured.' } }, ITEM_KEYS) : null), `${at}.i${ii}`)).filter(Boolean) as Item[];
        if (items.length) blocks.push({ type: 'items', items });
      } else if (b.type === 'checks') {
        const rows = (b.rows ?? []).map((r: Any, ri: number) => {
          const got = v.fill(`${at}.r${ri}`, r, ['label', 'detail'], ob?.rows?.[ri]);
          const why = got && unfit(v, got, [['status', got.status]]);
          if (why) v.refused.push({ where: `${at}.r${ri}`, sentence: String(got.label), why });
          return why ? null : got;
        }).filter(Boolean);
        if (rows.length) blocks.push({ type: 'checks', rows });
      } else if (b.type === 'bullets') {
        const rows = (b.rows ?? []).map((r: string, ri: number) => {
          const got = v.best(`${at}.r${ri}`, r, ob?.rows?.[ri]);
          if (got && unsupported(got, v.idsOf.get(got) ?? [])) { v.refused.push({ where: `${at}.r${ri}`, sentence: got, why: 'advice no read here supports' }); return null; }
          return got;
        }).filter(Boolean) as string[];
        if (rows.length) blocks.push({ type: 'bullets', title: v.best(`${at}.title`, b.title ?? '', ob?.title) || undefined, rows });
      }
    }
    // A title that fails gives way to the page's first checked item title; a page with neither is left out.
    title ||= (blocks.find((b) => b.type === 'items') as { items: Item[] } | undefined)?.items[0]?.title ?? null;
    if (blocks.length && title) pages.push({ eyebrow: eyebrow || '', title: cap(title), blocks: blocks.map((b) => (b.type === 'items' ? { ...b, items: b.items.map((it) => ({ ...it, title: cap(it.title) })) } : b)) });
  }
  return pages;
}

/**
 * Page 1's three numbers, chosen in code (owner, 30 Oct: "the 3 numbers that matter for this site"; a performance
 * report, so at most one is about search): the site's result against the days before; the visits that can buy (on
 * Phones when the computer visits act like visits that cannot buy), else all visits; Google's clicks, else the funnel's
 * biggest loss, else (CVL-939, owner pick B 16 Nov: a site with no Search Console and no funnel) the visits on the
 * device the second number does not show, which the review already reads. Each prints its fact and its comparison,
 * both checked like any sentence.
 */
export function coverNumbers(book: FactBook, siteType: string, used: (ids: string[]) => void = () => {}, byDevice = true): V6Spec['cover']['numbers'] {
  const result = siteType === 'shop' ? 'Visits that ended in a sale' : siteType === 'lead' ? 'Visits that ended in an enquiry' : 'Visits that ended in a result';
  const pick = (id: string, label: string, was?: string) => {
    const f = book.get(id); if (!f) return null;
    const before = was && book.get(was);
    used(before ? [id, was!] : [id]);
    // The label under the number says what it counts: the big number is the count alone ("1 visit").
    const bare = (d: string) => /^[\d.,]+ \w+/.exec(d)?.[0] ?? d;
    return { value: bare(f.display), label, sub: before ? `${bare(before.display)} in ${book.get('window_b')!.display}` : String(book.get('window_w')!.display) };
  };
  const notShoppers = [...book.facts.keys()].some((k) => k === 'sig_not_shoppers_device_desktop');
  const out = [
    pick('results_w', result, 'results_b') ?? pick('visits_w', 'Visits', 'visits_b'),
    notShoppers ? pick('device_phone_visits_w', 'Visits on Phones (the computer visits act like visits that cannot buy)', 'device_phone_visits_b') : pick('visits_w', 'Visits', 'visits_b'),
    pick('gsc_clicks_w', 'Clicks from Google', 'gsc_clicks_b') ?? pick('main_most_lost', 'Visits lost at the funnel’s biggest drop')
      ?? (!byDevice ? null : notShoppers ? pick('device_desktop_visits_w', 'Visits on Computers', 'device_desktop_visits_b') : pick('device_phone_visits_w', 'Visits on Phones', 'device_phone_visits_b')),
  ];
  return out.filter(Boolean) as V6Spec['cover']['numbers'];
}

/** A page holds about 440 px of body (a 720 px page less its title, note and foot); a block's height is estimated from its text. */
const BODY_PX = 440;
// Measured on the printed weekly sample (30 Oct): a status row 30 px, 48 when it wraps (a label over ~38 characters or
// a detail over ~110); a bullet 19 px a line of ~160 characters.
/**
 * An item's height: its title and labels (~80 px) and two rows of three cells, each row as tall as its longest cell at
 * ~58 characters a line of ~16.8 px (measured on the full-appendix fit test, 30 Oct: a long address sets the row).
 */
const itemPx = (it: Item): number => {
  const lines = (t: unknown) => Math.max(1, Math.ceil(String(t ?? '').length / 58));
  return 80 + 16.8 * (Math.max(lines(it.seen), lines(it.compared), lines(it.why)) + Math.max(lines(it.worth?.sentence), lines(it.fix?.step), lines(it.check)));
};
const heightOf = (b: Block): number => b.type === 'chart' ? 250
  : b.type === 'items' ? b.items.reduce((s, it) => s + itemPx(it), 0) + 12 * b.items.length
  : b.type === 'checks' ? 8 + b.rows.reduce((s, r) => s + (r.label.length > 38 || r.detail.length > 110 ? 48 : 30), 0)
  : b.type === 'bullets' ? 30 + b.rows.reduce((s, r) => s + 5 + 19 * Math.ceil(r.length / 160), 0) : b.type === 'table' ? 30 + 22 * b.rows.length : 50;
/** Splits a page whose blocks would overflow: what does not fit goes to the next page, under the same title. */
export function paginate(pages: SpecPage[]): SpecPage[] {
  const out: SpecPage[] = [];
  for (const pg of pages) {
    let cur: SpecPage = { ...pg, blocks: [] }; let used = 0;
    const flush = () => { if (cur.blocks.length) out.push(cur); cur = { ...pg, title: `${pg.title.replace(/[.;:]\s*$/, '')} (continued)`, blocks: [] }; used = 0; };
    for (const b of pg.blocks) {
      // Two items that do not fit with what is above go one by one.
      const pieces: Block[] = b.type === 'items' && heightOf(b) + used > BODY_PX ? b.items.map((it) => ({ type: 'items', items: [it] })) : [b];
      for (const piece of pieces) { if (used && used + heightOf(piece) > BODY_PX) flush(); cur.blocks.push(piece); used += heightOf(piece); }
    }
    flush();
  }
  return out;
}

/** Charts, drawn from the answers the facts came from (never from the writer). Empty when the read is missing. */
function chartsOf(g: Gathered): Partial<Record<Part, Block>> {
  const { W, B } = g.windows; const legend = { now: daysWords(W.from, W.to), before: daysWords(B.from, B.to) };
  const pairs = (label: string, name: (r: Any) => string): string => {
    const before = new Map(answerRows(g, `${label}_b`, 'rows').map((r) => [r.key, Number(r.visits)]));
    const rows = answerRows(g, `${label}_w`, 'rows').slice(0, 8).map((r) => ({ label: name(r), now: Number(r.visits), before: before.get(r.key) ?? 0 }));
    return rows.length ? pairsCompact(rows, legend) : '';
  };
  const out: Partial<Record<Part, Block>> = {};
  const dev = pairs('traffic_device', (r) => DEVICE[String(r.key)] ?? String(r.key));
  if (dev) out.a = { type: 'chart', svg: dev, caption: `Visits by device, ${legend.now} against ${legend.before} (measured).` };
  const src = pairs('traffic_source', (r) => String(r.label ?? r.key));
  if (src) out.b = { type: 'chart', svg: src, caption: `Visits by source, ${legend.now} against ${legend.before} (measured).` };
  const steps = answerRows(g, 'funnel_main_w', 'steps');
  const k = answerRows(g, 'funnels', 'funnels').findIndex((f) => f.id === g.answers.funnel_main_w?.funnel?.id);
  const before = k >= 0 ? answerRows(g, `funnel_${k}_b`, 'steps') : [];
  if (steps.length) out.c = { type: 'chart', svg: funnelSvg(steps.map((s, i) => ({ label: s.page_type ? `${STEP[s.event] ?? s.event} (${String(s.page_type).replace(/_/g, ' ')})` : STEP[s.event] ?? String(s.event), visits: Number(s.visits), before: before[i] ? Number(before[i].visits) : null })), { wentOn: '{share} went on', before: `${legend.before}:` }), caption: `The main funnel, all devices, ${legend.now} against ${legend.before} (measured).` };
  const days = answerRows(g, 'gsc_days', 'rows');
  if (days.length) out.e = { type: 'chart', svg: trendSvg(days as never, W, { shown: 'Times shown on Google (impressions)', clicks: 'Clicks' }, 1100, 210), caption: `Search Console by day; the review’s days shaded (indexed).` };
  const snaps = answerRows(g, 'seo_backlinks', 'snapshots');
  if (!out.e && snaps.length > 1) out.e = { type: 'chart', svg: columnsSvg(snaps.map((s) => ({ label: String(s.takenOn), value: Number(s.referringDomains) }))), caption: 'Sites linking to this one, at each check (estimated).' };
  return out;
}

/** Each read tool and where its facts were printed: a read fact by its answer, a worked-out one through its inputs. */
function usedIn(book: FactBook, v: Verifier, kind: 'monthly' | 'weekly'): Record<string, string> {
  const where: Record<string, string> = { ...NAMES, ...(kind === 'weekly' ? { c: 'The week' } : {}), cover: 'Page 1', plan: 'The plan', skills: 'Skills appendix' };
  const tools = (id: string, seen = new Set<string>()): string[] => {
    const f = book.get(id); if (!f || seen.has(id)) return []; seen.add(id);
    const own = f.src ? book.g.calls.filter((c) => c.label === f.src!.label).map((c) => c.tool) : [];
    return [...own, ...(f.from ?? []).flatMap((x) => tools(x, seen))];
  };
  const out: Record<string, Set<string>> = {};
  for (const [k, ids] of v.cited) for (const id of ids) for (const t of tools(id)) (out[t] ??= new Set()).add(where[k] ?? k);
  return Object.fromEntries(Object.entries(out).map(([t, s]) => [t, [...s].join(', ')]));
}

/** A read's failure in a fixed plain reason, never the raw error text (Orch review #1802). */
function plainReason(error: string | undefined, code?: string): string {
  // CVL-939 (owner, 23 Nov): a site with no main funnel is refused with code no_steps; that is the site, not a failure.
  if (code === 'no_steps') return 'no main funnel on this site yet';
  if (/tried to write|is not a read/i.test(error ?? '')) return 'not called: it would have changed the site’s data';
  if (/timeout|canceling statement|took too long/i.test(error ?? '')) return 'did not answer in time';
  if (/refused/i.test(error ?? '')) return 'refused for this site';
  return 'did not answer';
}

/** "What we read": every read tool, called or not, with what it held or why not. */
export function readsAppendix(g: Gathered, used: Record<string, string>): V6Spec['reads'] {
  const tools = [...TOOLS.filter((t) => t.class === 'read').map((t) => t.name), ...DOOR_READS, 'search console days (stored)'];
  return tools.map((tool) => {
    const mine = g.calls.filter((c) => c.tool === tool); const ok = mine.filter((c) => c.ok);
    const held = ok.length ? Object.entries(g.answers[ok[0]!.label] ?? {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${k} ${(v as unknown[]).length}`).join(', ').slice(0, 60) || 'an answer' : '—';
    const why = mine.length && !ok.length ? plainReason(mine[0]!.error, mine[0]!.code) : NOT_CALLED[tool] ?? g.notNeeded.find((n) => n.tool === tool)?.why;
    return { tool, called: mine.length ? `${ok.length}/${mine.length}` : 'no', data: held, used: used[tool] ?? why ?? 'read; nothing in it changed a conclusion' };
  });
}

export async function composeReview(g: Gathered, o: { host: string; siteType: string; kind: 'monthly' | 'weekly'; call: Call; madeOn: Date; attempts?: () => number }): Promise<Composed> {
  const book = new FactBook(g, ({ shop: 'sale', lead: 'enquiry', saas: 'sign-up' } as Record<string, string>)[o.siteType] ?? 'result');
  partA(book); partB(book); partC(book); partD(book); partE(book); signals(book);
  const v = new Verifier(book);
  // Pre-flight, before any writer call ($0): page 1's three numbers must exist in the facts, or there is no review.
  // CVL-939: visits by device stand in for a third number only where Search Console and the funnel are absent; a read of
  // theirs that failed or was refused keeps CVL-933's handling (our side, or too large), never a quiet swap.
  // A site with no main funnel is refused with code no_steps (cvl_funnel_report): the funnel is absent, as a missing
  // Search Console is, not a read that failed, so it neither blocks visits by device nor sends the review back to the queue.
  const failed = (c: Gathered['calls'][number]) => !c.ok && c.code !== 'no_steps';
  const byDevice = !g.calls.some((c) => failed(c) && /^(gsc_totals_|funnel_main_w$)/.test(c.label));
  const cover = coverNumbers(book, o.siteType, undefined, byDevice).length;
  if (cover < 3) {
    // CVL-933: a page-1 read that failed (the statement cap, a dropped connection) is our side, not too little: a plain
    // error, so make.ts puts the review back in the queue instead of telling the site its days held too little. A
    // window_too_large refusal is final (the same answer every try), so it stays too little until the owner's
    // Q-933-third-number says otherwise.
    const lost = g.calls.filter((c) => failed(c) && PAGE1_READS.includes(c.label) && c.code !== 'window_too_large');
    if (lost.length) throw new Error(`page 1 has ${cover} of its 3 numbers; reads failed: ${lost.map((c) => `${c.label} (${c.error ?? 'failed'})`).join('; ')}`);
    const tooLarge = g.calls.some((c) => !c.ok && PAGE1_READS.includes(c.label) && c.code === 'window_too_large');
    // CVL-939: page 1 has its first two numbers and nothing for the third at all, not even visits by device: the reason
    // names what is missing. With the visits themselves missing too, it stays "not enough data" (Bugs Lead).
    const noSearchNoGoal = !tooLarge && !book.get('gsc_clicks_w') && !book.get('main_most_lost')
      && coverNumbers(book, o.siteType, undefined, false).length === 2;
    throw new ReviewNotVerified(`page 1 has ${cover} of its 3 numbers in these dates`, [], 0, tooLarge, noSearchNoGoal);
  }
  let calls = 0;
  // No review can loop calls: past its ceiling a review fails, never sent. The model's own retries count too (each
  // vendor attempt the caller reports through `attempts`).
  const call: Call = async (p, s) => {
    if (Math.max(calls, o.attempts?.() ?? 0) >= MAX_CALLS[o.kind]) throw new ReviewNotVerified(`the writer's call ceiling (${MAX_CALLS[o.kind]}) was reached`, v.refused, Math.max(calls, 1));
    calls += 1; return o.call(p, s);
  };
  const win = daysWords(g.windows.W.from, g.windows.W.to);
  const input: WriterInput = { book, host: o.host, site: o.siteType, window: win, kind: o.kind, call };
  const charts = chartsOf(g);
  const parts: V6Spec['parts'] = []; const skills = new Map<string, { name: string; applied: string; why: string }>();
  // A dry run of the checks for the editor: why a sentence would be refused now (on a verifier of its own).
  const fails = (path: string, text: string) => {
    // The draft's path in the checks' own names, so rules that depend on where a sentence stands apply the same.
    const where = path.replace(/^pages\.(\d+)\.blocks\.(\d+)\.items\.(\d+)/, 'x.p$1.b$2.i$3').replace(/\.rows\.(\d+)/, '.r$1')
      .replace(/^cover\.actions\.(\d+)/, 'cover.a$1').replace(/^plan\.onSite\.(\d+)/, 'plan.on$1').replace(/^plan\.gettingPeople\.(\d+)/, 'plan.get$1');
    const d = new Verifier(book); return d.sentence(where, text) === null ? d.refused[0]?.why ?? null : null;
  };
  const runPart = async (key: Part | 'w', write: (fb?: string[]) => Promise<PartDraft>) => {
    let draft = await write(); const before = v.refused.length;
    let pages = checkPart(v, key === 'w' ? 'c' : key, await editDraft(draft, book, call, fails), draft);
    // Items that failed are left out; the writer is asked again only when nothing of the part survived (cost: 30 Oct).
    const failed = v.refused.slice(before);
    if (failed.length && !pages.length) { draft = await write(failed.map((f) => `${f.where}: "${f.sentence}" — ${f.why}`)); pages = checkPart(v, key === 'w' ? 'c' : key, draft); }
    // A skill row names a skill we have and says Yes, Yes, partly or No ("Yes partly" is the same answer, Orch review
    // #1802 r2); anything else is never printed.
    for (const s of draft.skills ?? []) {
      if (!s?.name || skills.has(s.name)) continue;
      if (/^yes,? partly$/i.test(String(s.applied))) s.applied = 'Yes, partly';
      if (!SKILL_NOTES.some((n) => n.name === s.name) || !onList('applied', s.applied)) { v.refused.push({ where: `skills.${String(s.name).slice(0, 40)}`, sentence: String(s.applied), why: 'a skill or an answer the review does not know' }); continue; }
      skills.set(s.name, { name: s.name, applied: String(s.applied), why: v.sentence(`skills.${s.name}`, s.why) || 'Applied in the items it fed.' });
    }
    return pages;
  };
  if (o.kind === 'monthly') {
    for (const part of ['a', 'b', 'c', 'd', 'e'] as Part[]) {
      const pages = await runPart(part, (fb) => writePart(input, part, fb));
      const chart = charts[part];
      if (chart && pages[0]) pages[0].blocks.unshift(chart);
      if (pages.length) parts.push({ key: part, name: NAMES[part], pages: paginate(pages) });
    }
  } else {
    const pages = await runPart('w', (fb) => writeWeekly(input, fb));
    if (pages.length) parts.push({ key: 'w', name: 'The week', pages: paginate(pages) });
  }
  // Page 1 and the plan, from the items that passed (their words still citing facts, for the plan's own check).
  const kept = parts.flatMap((p) => p.pages.flatMap((pg) => pg.blocks.flatMap((b) => (b.type === 'items' ? b.items.map((it) => ({ ...it, part: p.key as Part })) : []))));
  // The facts the kept words printed, so page 1 and the plan can say them again.
  const printed = new Set([...v.cited.values()].flatMap((s) => [...s]));
  let plan: PlanDraft = await writePlan(input, kept as never, printed);
  const checkPlan = (d: PlanDraft, od?: PlanDraft) => {
    const actions = (d.cover?.actions ?? []).map((a, i) => v.fill(`cover.a${i}`, a, ['title', 'why'], od?.cover?.actions?.[i]))
      .filter((a, i) => {
        const why = a && unfit(v, a, []);
        if (why) v.refused.push({ where: `cover.a${i}.title`, sentence: a!.title, why });
        return !!a && !why;
      }) as V6Spec['cover']['actions'];
    // A plan row stands on a fact its evidence prints; advice nothing read supports is left out.
    const row = (side: string) => (r: PlanRow, i: number): PlanRow | null => {
      const got = v.fill(`plan.${side}${i}`, r, ['change', 'evidence', 'worth.sentence', 'check'], (od?.plan as Any)?.[side === 'on' ? 'onSite' : 'gettingPeople']?.[i]);
      if (!got) return null;
      const refuse = (f: string, why: string) => { v.refused.push({ where: `plan.${side}${i}.${f}`, sentence: String((got as Any)[f]), why }); return null; };
      if (!(v.idsOf.get(got.evidence) ?? []).length) return refuse('evidence', 'a plan row that cites no fact');
      const why = unfit(v, got, [['stage', got.stage], ['who', got.who], ['size', got.size]]);
      return why ? refuse('change', why) : honest(got);
    };
    const onSite = (d.plan?.onSite ?? []).map(row('on')).filter(Boolean) as PlanRow[];
    const gettingPeople = (d.plan?.gettingPeople ?? []).map(row('get')).filter(Boolean) as PlanRow[];
    // Page 1 always has three actions: a short list is topped up from the plan's checked rows, in order.
    for (const r of [...onSite, ...gettingPeople]) if (actions.length < 3 && !actions.some((a) => a.title === r.change)) actions.push({ title: r.change, why: r.evidence });
    return { line: cap(v.best('cover.line', d.cover?.line, od?.cover?.line) ?? ''), numbers: coverNumbers(book, o.siteType, (ids) => v.used('cover', ids), byDevice), actions,
      onSite, gettingPeople,
      // "Do first" is page 1's first action: one message on both pages.
      first: actions[0] ?? null };
  };
  const before = v.refused.length; let p = checkPlan(await editDraft(plan, book, call, fails), plan);
  const thin = (x: typeof p) => !x.line || x.actions.length < 3 || !x.first || !(x.onSite.length + x.gettingPeople.length);
  if (thin(p)) { plan = await writePlan(input, kept as never, printed, v.refused.slice(before).map((f) => `${f.where}: "${f.sentence}" — ${f.why}`)); p = checkPlan(plan); }
  if (p.numbers.length < 3 || !(p.onSite.length + p.gettingPeople.length) || !p.first) throw new ReviewNotVerified(`page 1 or the plan did not pass its checks (${p.numbers.length} numbers, ${p.onSite.length + p.gettingPeople.length} plan rows)`, v.refused, calls);
  // A skill a kept item names applied, whether or not the writer gave it a row; the plan is always planning-improvements.
  for (const it of kept) if (it.skill && SKILL_NOTES.some((n) => n.name === it.skill) && !skills.has(it.skill)) skills.set(it.skill, { name: it.skill, applied: 'Yes', why: `Fed the item “${it.title}”.` });
  if (!skills.has('planning-improvements')) skills.set('planning-improvements', { name: 'planning-improvements', applied: 'Yes', why: 'Ordered the plan: measurement first, then repairs, the biggest leak, and new visitors last.' });
  // A skill no part wrote a row for: a weekly runs the rest in the monthly review; a monthly says the skill's own reason.
  for (const n of SKILL_NOTES) if (!skills.has(n.name)) skills.set(n.name, o.kind === 'weekly' ? { name: n.name, applied: 'Not this week', why: 'Run in the monthly review.' } : { name: n.name, applied: 'No', why: n.notApplied });
  const spec: V6Spec = {
    host: o.host, window: win, madeOn: o.madeOn.toISOString().slice(0, 10), label: o.kind === 'weekly' ? 'Weekly site report' : 'Site report', foot: `${o.host} · ${win}`,
    cover: { line: p.line, numbers: p.numbers.slice(0, 3), actions: p.actions.slice(0, 3) },
    parts, plan: { onSite: p.onSite, gettingPeople: p.gettingPeople, first: p.first },
    skills: [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)), reads: readsAppendix(g, usedIn(book, v, o.kind)),
  };
  return { spec, checked: v.checked, refused: v.refused, calls };
}
