/**
 * CVL-583 v6 — the writer: the review's words, part by part, from the facts and the skills. One call per part (A–E),
 * then one for page 1 and the plan (F) from the items the parts kept; a weekly review is one slim call. The model
 * phrases the facts in its own words (owner, 30 Oct: natural prose); every number it prints is bound to the fact it
 * comes from by value, unit and group (bind.ts), so every number on the page is one the reads returned. Its JSON is
 * checked (verify.ts) before anything is printed. openai/gpt-5 for monthly and weekly reviews, every call recorded in
 * vendor_calls; no platform cap (owner, 30 Oct): each workspace's REVIEW_CAP bounds its reviews.
 */
import { BANNED } from '../../../packages/db/src/owner-words';
import type { Fact, FactBook, Part } from './facts';
import { notesFor, SKILL_NOTES } from './skill-notes';
import type { Item, PlanRow, Stage } from './html';

/** A fact as the writer reads it: what it prints, what it means, how it is known (signals marked). */
const line = (f: Fact) => `- ${f.id.startsWith('sig_') ? 'SIGNAL: ' : ''}${f.display} — ${f.meaning} (${f.cls})`;

/** Every writer call is recorded in vendor_calls under this feature (the spend stays visible; owner, 30 Oct). */
export const WRITER_FEATURE = 'site-review';

export type Call = (payload: unknown, spine: string) => Promise<string>;
export interface PartDraft { pages: Array<{ eyebrow: string; title: string; blocks: unknown[] }>; skills: Array<{ name: string; applied: string; why: string }> }
export interface PlanDraft {
  cover: { line: string; actions: Array<{ title: string; why: string }> };
  plan: { onSite: PlanRow[]; gettingPeople: PlanRow[] };
}

const PARTS: Record<Part, string> = {
  a: 'Can we trust the numbers? Is the tag sending, is the result counted, are the funnels wired, which visits likely cannot buy (and the headline with and without them), are page types sorted, is Search Console connected.',
  b: 'Who came, and from where: sources now against before, paid visits and where they landed, devices, countries, which source the results came from (credit rules are Estimates).',
  c: 'What they did, and where results came from: the main funnel step by step against before and by device, the biggest loss closest to the money, the way to buy, landing pages and pages below their kind, site search.',
  d: 'Where they struggled: repeated clicks, clicks that did nothing, forms, errors visitors hit, page speed, how far people read, and one recorded moment per top spot.',
  e: 'Will people find you: Google clicks, times shown, the share who clicked and position against before, the searches and pages, rankings, the crawl and its issues (by language folder when the site has one), rivals, links, AI answers, content to write; agent readiness is not measured.',
};

const RULES = [
  'You write one part of a website owner’s monthly site review. Plain English, for a busy owner. Reply with JSON only.',
  'NUMBERS: write each number as a fact gives it, in digits, with the word it counts and whose it is beside it: "200 visits on Phones", "0.5% of visits on Phones ended in a sale", "90 people hit the theme’s script error". You may round a percent or a time (0.4%), never a count. A number no fact gives, a total you add up, a difference you work out, or a number without its unit and group is refused. Dates only as the windows are written ("19–25 Oct").',
  'Phrase the facts in your own words, as a person would say them; do not paste their wording or list them. A sentence carries at most three numbers: the ones that make its point. A page, a search or a file is written exactly as its fact gives it.',
  'Every item is a chain: seen (with its denominator and window) → compared (the same kind: the days before, the same device, the same kind of page; never an industry average) → why (say "linked to" unless the cause is shown) → worth (only "measured" from facts, or "not_measured" and why; never invent money) → fix (one concrete step, who: owner|developer|marketer, size: small|medium|large) → check (the reading the next review repeats).',
  `Words: visits (not sessions), sales / enquiries / sign-ups, to-dos, Estimate, "where people get stuck", Phones and Computers. Never write: ${Object.keys(BANNED).join(', ')}, a retired name for a room or an allowance, or any tool, table or code name.`,
  'Too few to call is said as such: under the skill’s minimum, write "too few to call", never "no problem". Say each gap once, with how to fill it.',
  'Never a relative time ("this week", "last month", "today", "recently"): name the window by its dates, and the one before by its dates.',
  'A page, product or search is named as its fact gives it: never type a path or a file yourself.',
  'SIGNALS first: facts marked SIGNAL are the skills’ own checks, already run in code with their rule in the meaning. Build your items from them first, in their words, and never contradict one (a "clean the base first" signal is visits that likely cannot buy, never a broken page or button; judge every rate without that group).',
  'MEASUREMENT is an item only when a fact shows the measuring broken: the tag not sending, the result not counted, a funnel waiting for events the site never sent, Search Console not connected. Few results is not a measurement problem. A number not in your facts is not missing on the site: never ask to add or record a measurement because you were not given it.',
  'ERRORS: name an error by its plain name ("a script error in the Recently Viewed Products code"). Its raw message and file location go only in a developer’s fix step, never in the owner’s words.',
  'LABELS: never list figures with commas or "and": each number gets its own words.',
  'PLAIN WORDS: write for an owner, in whole sentences. Never "CTR" (say "share who clicked"), never "clean the base", never "loud". A page title is a plain sentence an owner would say.',
  'TO-DOS: one whole sentence, one small step a person can do, starting with a verb: "Watch ten recordings of computer visits and note their country and where they came from." Never ask for hundreds of anything.',
  'ADVICE needs a reading: layout (move a button, above the fold, full-width) only with recordings, repeated or dead clicks or scroll depth; otherwise the step is to watch ten phone recordings that reached a product page and note where people stop. A file that did not load with no error status is mostly visitors’ connections: say to check it loads, never to replace it.',
  'A page title is at most 90 characters.',
  'At most 2 items per page, at most 3 pages. A page title is its conclusion in one sentence. Leave out what is fine unless it reassures the owner about something they would worry about.',
];

const OUT_PART = '{"pages":[{"eyebrow":"short topic","title":"the conclusion","blocks":[{"type":"items","items":[{"title":"","stage":"measurement|repair|leak|supply","seen":"","compared":"","why":"","worth":{"kind":"measured|not_measured","sentence":""},"fix":{"step":"","who":"","size":""},"check":"","skill":"skill-name"}]},{"type":"checks","rows":[{"status":"ok|attention|broken|not_measured","label":"","detail":""}]},{"type":"bullets","title":"","rows":[""]}]}],"skills":[{"name":"skill-name","applied":"Yes|Yes, partly|No","why":"what it fed, or why not"}]}';

const notesText = (part: string) => notesFor(part).map((n) => `## ${n.name}\nApplies: ${n.applies}\nNot applied when: ${n.notApplied}\nRules:\n- ${n.rules.join('\n- ')}\nNever:\n- ${n.never.join('\n- ')}\nItem title: ${n.itemTitle}`).join('\n\n');

export function partSpine(part: Part): string {
  return [...RULES, `This part (${part.toUpperCase()}): ${PARTS[part]}`, `Reply exactly in this JSON shape: ${OUT_PART}`,
    'In "skills", give one row for every skill below: applied "Yes", "Yes, partly" or "No", and why in plain words.', `The skills to apply:\n\n${notesText(part)}`].join('\n');
}

export function planSpine(weekly: boolean): string {
  const plan = SKILL_NOTES.find((n) => n.name === 'planning-improvements')!;
  return [...RULES.slice(1, 7), ...RULES.filter((r) => /^(?:ERRORS|LABELS|PLAIN WORDS|ADVICE)\b/.test(r)),
    `You write page 1 and the plan of a ${weekly ? 'weekly' : 'monthly'} site review from the items the parts kept (each already checked).`,
    'Page 1 (its three numbers are chosen in code): a one-sentence "line" saying what the period was for the business, and the top 3 actions, taken in the plan’s order.',
    'Write "not measured" in words; never a code word like not_measured.',
    `The plan, in this order (planning-improvements): measurement first, then repairs, then the biggest leak, then new visitors last. "onSite" and "gettingPeople", at most ${weekly ? 4 : 8} rows each. Page 1’s first action is the one to do first across both sides (the plan prints it as "Do first"): its "why" says why it outranks the rest.`,
    'Every plan row comes from a kept item or a signal. Its "evidence" is one sentence with at least one number from the facts, labelled ("20 clicks from Google in 1–7 Mar, down from 30"); a row without one is left out.',
    RULES.find((r) => r.startsWith('MEASUREMENT'))!,
    `Rules from planning-improvements:\n- ${plan.rules.join('\n- ')}`,
    'Reply with JSON only: {"cover":{"line":"","actions":[{"title":"","why":""}]},"plan":{"onSite":[{"stage":"measurement|repair|leak|supply","change":"","evidence":"","worth":{"kind":"measured|not_measured","sentence":""},"who":"","size":"","check":""}],"gettingPeople":[]}}',
  ].join('\n');
}

/** The model's JSON, without the fence a model sometimes puts round it. */
export function parseJson<T>(reply: string): T {
  const body = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(body) as T;
}

export interface WriterInput { book: FactBook; host: string; site: string; window: string; kind: 'monthly' | 'weekly'; call: Call }

/** One call, and one more when the reply is not valid JSON (said to the model); a second bad reply throws. */
async function ask<T>(i: WriterInput, payload: Record<string, unknown>, spine: string): Promise<T> {
  const first = await i.call(payload, spine);
  try { return parseJson<T>(first); } catch (e) {
    return parseJson<T>(await i.call({ ...payload, your_last_reply_was_not_valid_json: String((e as Error).message).slice(0, 120) }, spine));
  }
}

export async function writePart(i: WriterInput, part: Part, feedback?: string[]): Promise<PartDraft> {
  const payload = { site: i.host, kind_of_site: i.site, window: i.window, part, facts: i.book.of(part).map(line).join('\n'), ...(feedback?.length ? { rewrite_these: feedback } : {}) };
  return ask<PartDraft>(i, payload, partSpine(part));
}

/** Page 1 and the plan, from the items the parts kept and every fact they printed (`cited`, from the checks). */
export async function writePlan(i: WriterInput, items: Array<Item & { part: Part; stage: Stage }>, cited: Set<string>, feedback?: string[]): Promise<PlanDraft> {
  const facts = [...i.book.facts.values()].filter((f) => cited.has(f.id) || f.id.startsWith('sig_') || /^(visits|results|rate|gsc_clicks|gsc_shown|gsc_ctr|window)_[wb]$/.test(f.id))
    .map(line).join('\n');
  const payload = { site: i.host, kind_of_site: i.site, window: i.window, items, facts, ...(feedback?.length ? { rewrite_these: feedback } : {}) };
  return ask<PlanDraft>(i, payload, planSpine(i.kind === 'weekly'));
}

/**
 * The weekly review (owner, 30 Oct: slim): one call over every part's leading facts, at most 3 pages — what changed
 * against the week before, where people got stuck, and search this week — then the plan call with at most 4 rows a side.
 */
export async function writeWeekly(i: WriterInput, feedback?: string[]): Promise<PartDraft> {
  // Every signal, then each part's leading facts.
  const facts = (['a', 'b', 'c', 'd', 'e'] as Part[]).map((p) => i.book.of(p).filter((f, n) => f.id.startsWith('sig_') || n < 45).map(line).join('\n')).join('\n');
  const spine = [...RULES, 'This is the WEEKLY review: at most 3 pages, at most 4 items in all. Lead with what changed against the week before (only where there is enough to compare: at least 30 visits in the segment, else "too few to call"), then where people got stuck, then search. A check is the reading the next weekly review repeats. The review is read days after its week: never write "this week" or "last week": write the dates.',
    `Reply exactly in this JSON shape: ${OUT_PART}`, 'In "skills", give a row only for the skills you applied.',
    `The skills to apply:\n\n${SKILL_NOTES.map((n) => `## ${n.name}\nApplies: ${n.applies}\nRules:\n- ${n.rules.join('\n- ')}\nNever:\n- ${n.never.join('\n- ')}`).join('\n\n')}`].join('\n');
  return ask<PartDraft>(i, { site: i.host, kind_of_site: i.site, window: i.window, facts, ...(feedback?.length ? { rewrite_these: feedback } : {}) }, spine);
}
