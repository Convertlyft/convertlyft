/**
 * CVL-519 — the v4 deck's findings, made from a review's facts for every site: one page each, with the whole chain of
 * reasoning (saw → compared → in plain words → ruled out → worth → fix → check), the number that leads it, a chart and
 * the page's own phone screen when one is stored. Each sentence is owner-words with the facts filled in. The plain
 * words are only ever the writer's checked words (S4), and only on the to-do whose subject the writer wrote about (the
 * first page below its kind, the first error listed; its add-to-cart words count every press, so no button's to-do
 * takes them). They say what the counts show, never a cause (writer.ts), so they are never labelled WHY. WORTH is an
 * Estimate only in a review of 28 days or more (G12).
 */
import { MIN_SAMPLE } from '../../packages/db/src/behaviour-rules';
import { REVIEWS } from '../../packages/db/src/owner-words';
import { chain, esc, frame, pairSvg, tag, type TagKind } from './deck';
import type { ReviewFacts } from './facts';

/** The most findings a review leads with: the v4 decks carried four to six. */
export const FINDINGS_SHOWN = 5;
/** Pages below their kind that get a finding page of their own (the rest stay in the item's table). */
const PAGE_FINDINGS = 3;

export interface Finding {
  kind: 'page' | 'cart' | 'error';
  title: string;
  hero: string;
  heroNote: string;
  chart?: string;
  saw: string;
  compared?: string;
  /** The writer's checked words, on the to-do they are about only. */
  said?: string;
  ruled?: string;
  worth: string;
  /** null: no tag (a review under 28 days says where the worth is, G12). */
  worthTag: TagKind | null;
  method?: string;
  fix: string;
  who: string;
  check: string;
  phone?: { src: string; alt: string };
}

const D = REVIEWS.deck;
const fill = (t: string, v: Record<string, string | number>): string => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
const n = (x: number): string => x.toLocaleString('en-US');
const one = (x: number): string => x.toLocaleString('en-US', { maximumFractionDigits: 1 });
const pct = (r: number): string => `${(r * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
/** "Next step: open …" → "Open …": the chain's label already says which step it is. */
const step = (s: string): string => { const t = s.replace(/^[^:]{3,24}:\s*/, ''); return t.charAt(0).toUpperCase() + t.slice(1); };
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
const short = (s: string, max = 70): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function findingsOf(facts: ReviewFacts, words: { did: string; many: string }, money: boolean): Finding[] {
  const out: Finding[] = [];
  const P = REVIEWS.pageItems;
  for (const [i, r] of (facts.pages?.below ?? []).slice(0, PAGE_FINDINGS).entries()) {
    const kind = lower(r.kind);
    const shot = facts.shots?.[r.path];
    out.push({
      kind: 'page',
      title: fill(D.pageTitle, { path: r.path, had: n(r.converted), visits: n(r.visits), many: words.many, expected: one(r.expected) }),
      hero: `${n(r.converted)} <small>vs</small> ${esc(one(r.expected))}`,
      heroNote: fill(D.pageHeroNote, { many: words.many.charAt(0).toUpperCase() + words.many.slice(1), kind }),
      chart: pairSvg(r.converted, r.expected, { had: D.had, expected: D.expected }),
      saw: fill(D.pageSaw, { visits: n(r.visits), path: r.path, had: n(r.converted), did: words.did }),
      compared: fill(D.pageCompared, { kind, expected: one(r.expected), many: words.many }),
      said: i === 0 ? facts.said?.pages : undefined,
      // "Not luck" only under 1 in 100; a page under 1 in 20 is worth watching, no more (#1729 M1).
      ruled: r.tier === 'strong_below' ? fill(D.pageRuled, { chance: lower(P.strong) }) : D.pageWatch,
      worth: money ? fill(D.pageWorth, { short: one(r.short), many: words.many }) : D.worthWeekly,
      worthTag: money ? 'est' : null,
      method: money ? D.pageMethod : undefined,
      fix: step(P.fix), who: D.whoPages, check: step(P.check),
      ...(shot ? { phone: { src: shot, alt: fill(P.shotCaption, { path: r.path }) } } : {}),
    });
  }
  const a = facts.checkout?.addToCart;
  const b = a?.buttons[0];
  if (a && b && b.unanswered > 0 && b.presses >= MIN_SAMPLE) {
    const v = { unanswered: n(b.unanswered), presses: n(b.presses), button: b.button, kind: lower(b.kind) };
    out.push({
      kind: 'cart', title: fill(D.cartTitle, v), hero: esc(pct(b.unanswered / b.presses)), heroNote: fill(D.cartHeroNote, v),
      saw: fill(D.cartSaw, v), compared: fill(D.cartCompared, { unanswered: n(a.unanswered), presses: n(a.presses) }),
      worth: D.cartWorth, worthTag: 'nm', fix: D.cartFix, who: D.whoCart, check: D.cartCheck,
    });
  }
  const e = (facts.errors ?? []).find((x) => x.buyingVisits > 0);
  if (e) {
    out.push({
      kind: 'error', title: fill(D.errTitle, { people: n(e.people), error: short(e.title) }), hero: esc(n(e.people)),
      heroNote: fill(D.errHeroNote, { first: e.firstSeen }), saw: fill(D.errSaw, { people: n(e.people), buying: n(e.buyingVisits) }),
      said: e === facts.errors?.[0] ? facts.said?.errors : undefined, worth: D.errWorth, worthTag: 'nm', fix: step(REVIEWS.errors.fix), who: D.whoErrors, check: D.errCheck,
    });
  }
  return out.slice(0, FINDINGS_SHOWN);
}

/** One finding's page, laid out as the v4 leak page: the number and its chart, the chain, the phone screen. */
export function findingPage(f: Finding, no: number, ctx: { foot: string; mark: string; note: string }): string {
  const kindWord = f.kind === 'page' ? D.kindPage : f.kind === 'cart' ? D.kindCart : D.kindError;
  const cols = f.phone ? '400px 1fr 150px' : '440px 1fr';
  const body = `<div class="grid" style="grid-template-columns: ${cols}">`
    + `<div><div class="card ${f.kind === 'error' ? 'broken' : 'leak'}"><div class="big">${f.hero}</div><div class="small">${esc(f.heroNote)}</div></div>`
    + `${f.chart ? `<div class="card" style="margin-top: 10px">${f.chart}</div>` : ''}</div>`
    + chain([
      { label: D.saw, body: esc(f.saw) },
      { label: D.compared, body: f.compared && esc(f.compared) },
      { label: D.plain, body: f.said && esc(f.said) },
      { label: D.ruled, body: f.ruled && esc(f.ruled) },
      { label: D.worth, body: `${esc(f.worth)}${f.worthTag ? ` ${tag(f.worthTag)}` : ''}`, cls: 'w', meta: f.method },
      { label: D.fix, body: esc(f.fix), cls: 'f', meta: f.who },
      { label: D.check, body: esc(f.check), cls: 'c' },
    ])
    + (f.phone ? `<div><div class="phone"><img src="${esc(f.phone.src)}" alt="${esc(f.phone.alt)}"></div><div class="small" style="font-size: 10px">${esc(f.phone.alt)}</div></div>` : '')
    + '</div>';
  return frame({ eyebrow: fill(D.findingEyebrow, { no, kind: kindWord }), kind: f.kind === 'error' ? 'broken' : 'leak', title: f.title, body, note: ctx.note, foot: ctx.foot, mark: ctx.mark });
}

/** The short version's table and the actions page's rows, from the same findings in the same order. */
export function changeRows(fs: Finding[], money: boolean): string {
  return fs.map((f, i) => `<tr><td><span class="num">${i + 1}</span></td><td><b>${esc(f.title)}</b></td>`
    + `<td>${f.worthTag === 'est' ? `${esc(f.worth)} ${tag('est')}` : money || f.kind !== 'page' ? tag('nm') : esc(D.worthWeekly)}</td><td>${esc(f.who)}</td></tr>`).join('');
}

export function actionRows(fs: Finding[]): string {
  return fs.map((f, i) => `<tr><td><span class="num">${i + 1}</span></td><td><b>${esc(f.fix)}</b><div class="small">${esc(f.title)}</div></td>`
    + `<td>${esc(f.who)}</td><td class="small">${esc(f.check)}</td></tr>`).join('');
}
