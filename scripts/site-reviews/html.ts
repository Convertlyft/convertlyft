/**
 * CVL-519 — the review as HTML, printed to PDF by pdf.ts, in the v4 deck's look (deck.ts; owner, 28 Oct: "the same V4
 * deck, live and automated"): a dark cover with the site's own screens, the short version (the three figures and what
 * to change), who visited, one page per finding with its chain of reasoning (findings.ts), each item's evidence, what
 * is working, search and rivals, the re-check, what to do next, and the questions that rebuild it in an AI app. Every
 * number comes from the facts (cvl_kpi's own figures); a figure that does not exist says so with cvl_kpi's own
 * reason, never a zero. Words come from owner-words REVIEWS.
 */
import { RESULTS, REVIEWS, rateLine } from '../../packages/db/src/owner-words';
import type { ReviewFacts } from './facts';
import { BRAND_BLUE, deckCss, esc, frame, mark, numberPages, tag } from './deck';
import { actionRows, changeRows, findingPage, findingsOf } from './findings';

/** G21: the monthly Visits + Search floor (400 real visits per 30 days), scaled by the window's days. */
export const VISITS_FLOOR_PER_30_DAYS = 400;
/** G12: money (and the Estimate of what a fix is worth) only in reviews of 28 days or more; shorter ones show counts only. */
export const MONEY_DAYS = 28;
/**
 * Owner, 28 Oct (option B): the cover says a surge with no more results, for every site, naming no cause: visits at
 * least `times` the days before, from at least `minBefore` (G21's 30, so a handful never reads as a surge), with the
 * result no higher. The figures are cvl_kpi's own value and previous.
 */
export const SURGE = { times: 2, minBefore: 30 } as const;
export const PAGE = { width: 1280, height: 720 } as const;

import type { Fig } from './headline';
import type { PageFacts, PageRow } from './pages';
import { BANDS_IN_REVIEW, type CheckoutFacts } from './checkout';
import type { ErrorRow } from './errors';
import { LIKELY_NOT_SHOPPERS, type VisitorFacts } from './visitors';
import type { SearchFacts } from './search';

const D = REVIEWS.deck;
const fill = (t: string, v: Record<string, string | number>): string => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
/** cvl_kpi's reasons are written for an AI app too and name its tools "(cvl_…, cvl_…)"; a review a person reads drops them. */
const plain = (reason: string): string => reason.replace(/\s*\((?:cvl_\w+(?:,\s*)?)+\)/g, '');
const n = (x: number): string => x.toLocaleString('en-US');
const pct = (r: number): string => `${(r * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const DAY_MS = 86_400_000;
export const daysIn = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;

/** The page frame's shared parts: the foot line, the mark, the footnote (and the writer's words for an item). */
interface Ctx { foot: string; mark: string; note: string; said?: string }

function resultWords(facts: ReviewFacts) {
  const type = facts.headline.siteType;
  return RESULTS[(type in RESULTS ? type : 'unknown') as keyof typeof RESULTS];
}

/** One figure as a v4 card: the value, then its comparison (or why there is none), or cvl_kpi's reason it is absent. */
function tile(label: string, fig: Fig, show: (v: number) => string, days: number, cls = ''): string {
  if (fig.state !== 'ok' || fig.value === undefined) {
    return `<div class="card"><div class="small" style="margin-top: 0">${esc(label)}</div><div class="small">${esc(fill(REVIEWS.pdf.notMeasured, { label, reason: plain(fig.reason ?? '') }))}</div></div>`;
  }
  const before = fig.previous === undefined ? REVIEWS.pdf.noBefore : fill(REVIEWS.pdf.before, { value: show(fig.previous), days });
  return `<div class="card ${cls}"><div class="small" style="margin-top: 0">${esc(label)}</div><div class="big ${cls === 'blue' ? 'blue small-n' : ''}">${esc(show(fig.value))}</div><div class="small">${esc(before)}</div></div>`;
}

/** S5: what each named page had beside what its kind's rate gives, as labelled bars (an inline SVG; nothing fetched). */
function barsSvg(rows: PageRow[], colour: string): string {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.converted, r.expected)));
  const LABEL = 260; const W = 620; const row = 40; const h = rows.length * row + 24;
  const bar = (v: number) => Math.max(2, Math.round((v / max) * W));
  const grey = 'hsl(220, 15%, 86%)';
  return `<svg class="bars" width="${LABEL + W}" height="${h}" viewBox="0 0 ${LABEL + W} ${h}" role="img" aria-label="${esc(`${REVIEWS.pageItems.chartHad} / ${REVIEWS.pageItems.chartExpected}`)}">`
    + rows.map((r, i) => `<text x="0" y="${i * row + 20}" font-size="13" font-family="JetBrains Mono, monospace">${esc(r.path.length > 34 ? `${r.path.slice(0, 33)}…` : r.path)}</text>`
      + `<rect x="${LABEL}" y="${i * row + 4}" width="${bar(r.expected)}" height="13" fill="${grey}"/>`
      + `<rect x="${LABEL}" y="${i * row + 19}" width="${bar(r.converted)}" height="13" fill="${colour}"/>`).join('')
    + `<rect x="${LABEL}" y="${h - 14}" width="10" height="10" fill="${colour}"/><text x="${LABEL + 14}" y="${h - 5}" font-size="12">${esc(REVIEWS.pageItems.chartHad)}</text>`
    + `<rect x="${LABEL + 70}" y="${h - 14}" width="10" height="10" fill="${grey}"/><text x="${LABEL + 84}" y="${h - 5}" font-size="12">${esc(REVIEWS.pageItems.chartExpected)}</text></svg>`;
}

function pagesSection(p: PageFacts | null, words: { did: string; many: string }, c: Ctx, teach: boolean, money: boolean, shots: Record<string, string>): string {
  if (!p) return '';
  const P = REVIEWS.pageItems;
  const eyebrow = fill(P.titleBelow, { did: words.did });
  const window = `<p class="note small">${esc(fill(P.window, { from: p.window.from, to: p.window.to }))}</p>`;
  const ask = teach ? `<p class="note small">${esc(fill(P.askAi, { from: p.window.from, to: p.window.to }))}</p>` : '';
  const page = (title: string, body: string, kind: '' | 'leak' | 'win' = 'leak', said?: string) => frame({ eyebrow, kind, title, body, said, note: c.note, foot: c.foot, mark: c.mark });
  if (p.judged === 0) return page(P.notJudged, window, 'leak', c.said);
  const table = (rows: PageRow[]) => `<div class="card" style="margin-top: 14px"><table class="rows"><thead><tr><th>${esc(P.colPage)}</th><th>${esc(P.colKind)}</th>`
    + `<th>${esc(fill(P.colHad, { many: words.many }))}</th><th>${esc(P.colExpected)}</th><th>${esc(P.colChance)}</th></tr></thead><tbody>`
    + rows.map((r) => `<tr><td class="path">${esc(r.path)}</td><td>${esc(r.kind)}</td><td>${esc(`${n(r.converted)} ${fill(REVIEWS.pdf.ofVisits, { n: n(r.visits) })}`)}</td>`
      + `<td>${esc(r.expected.toLocaleString('en-US', { maximumFractionDigits: 1 }))}</td><td>${esc(r.tier === 'watch_below' ? P.watch : P.strong)}</td></tr>`).join('')
    + '</tbody></table></div>';
  // More than two pages below their kind: the bars take a page of their own, so neither runs past one PDF page.
  const chartApart = p.below.length > 2;
  const title = fill(p.below.length === 1 ? D.belowTitleOne : D.belowTitle, { count: n(p.below.length), many: words.many });
  const below = p.below.length === 0 ? page(P.none, `${window}${ask}`, '', c.said)
    : page(title, `${window}${table(p.below)}${chartApart ? '' : barsSvg(p.below, 'hsl(45, 90%, 45%)')}`
      + (money ? `<p class="note">${esc(fill(P.worth, { short: n(Math.round(p.below.reduce((t, r) => t + r.short, 0))), many: words.many }))} ${tag('est')}</p>` : '')
      // The next step and how we will know stand on each page's own to-do and on "Do these next", not here again.
      + ask, 'leak', c.said)
      + (chartApart ? page(title, `${window}<div class="card" style="margin-top: 14px">${barsSvg(p.below, 'hsl(45, 90%, 45%)')}</div>`) : '')
      + shotsPage(p.below, shots, eyebrow, c);
  const above = p.above.length === 0 ? ''
    : frame({ eyebrow: fill(P.titleAbove, { did: words.did }), kind: 'win', title: fill(p.above.length === 1 ? D.aboveTitleOne : D.aboveTitle, { count: n(p.above.length), many: words.many }),
      body: `${window}${table(p.above)}`, note: c.note, foot: c.foot, mark: c.mark });
  return below + above;
}

/** S1: who visited, the base cleaned under the printed rule (each marked group on its own), nothing taken out. */
function visitorsSection(v: VisitorFacts | null | undefined, words: { did: string; many: string; headline: string }, c: Ctx, teach: boolean): string {
  if (!v || v.totals.visits === 0) return '';
  const V = REVIEWS.visitors;
  const secs = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} s`);
  const share = (x: number | null) => (x === null ? '—' : pct(x));
  const table = `<div class="card" style="margin-top: 14px"><table><thead><tr><th>${esc(V.colCountry)}</th><th>${esc(V.colVisits)}</th><th>${esc(words.headline)}</th><th>${esc(V.colFirst)}</th><th>${esc(V.colTime)}</th></tr></thead><tbody>`
    + v.countries.map((x) => `<tr><td>${esc(x.key)}</td><td>${n(x.visits)}</td><td>${n(x.converted)}</td><td>${esc(share(x.newShare))}</td><td>${esc(secs(x.engagedMs))}</td></tr>`).join('')
    + '</tbody></table></div>';
  const R = LIKELY_NOT_SHOPPERS;
  const rule = fill(V.rule, { share: pct(R.minShare), min: n(R.minVisits), did: words.did, first: pct(R.minNewShare), seconds: String(R.maxEngagedMs / 1000) });
  const marked = v.marked.length === 0 ? `<p class="note">${esc(V.none)}</p>`
    : v.marked.map((m) => `<p class="note">${esc(fill(V.marked, {
      group: fill(m.by === 'country' ? V.fromCountry : V.landingOn, { key: m.key }), visits: n(m.visits),
      without: n(m.withoutVisits), converted: n(m.withoutConverted), many: words.many,
      rate: m.withoutVisits > 0 ? pct(m.withoutConverted / m.withoutVisits) : '—',
    }))}</p>`).join('');
  const ask = teach ? `<p class="note small">${esc(fill(V.askAi, { from: v.window.from, to: v.window.to }))}</p>` : '';
  const top = v.countries[0];
  const title = v.marked.length === 1 ? D.visitorsMarkedTitleOne : v.marked.length > 1 ? fill(D.visitorsMarkedTitle, { count: n(v.marked.length) })
    : top ? fill(D.visitorsTitle, { key: top.key, share: pct(top.visits / v.totals.visits) }) : V.title;
  return frame({ eyebrow: V.title, title, said: c.said, note: c.note, foot: c.foot, mark: c.mark,
    body: `<p class="note small">${esc(fill(V.window, { from: v.window.from, to: v.window.to }))}</p>${table}${marked}<p class="note small">${esc(rule)}</p>${ask}` });
}

/** S2: the way to buy, checked (shops): the tools' own counts, read by the reader, no claim of lost sales. */
function checkoutSection(x: CheckoutFacts | null | undefined, c: Ctx, teach: boolean, money: boolean): string {
  const C = REVIEWS.checkout;
  // G12: the cart-value bands are money, so a review under 28 days keeps only the counts.
  const values = money ? x?.values ?? null : null;
  const window = (w: { from: string; to: string }) => `<p class="note small">${esc(fill(C.window, w))}</p>`;
  if (x?.notMeasured) {
    return frame({ eyebrow: C.title, kind: 'leak', title: x.notMeasured === 'busy' ? C.notMeasured : C.notMeasuredFailed, body: window(x.window), note: c.note, foot: c.foot, mark: c.mark });
  }
  if (!x || (!x.addToCart && !values)) return '';
  const title = x.addToCart
    ? (x.addToCart.unanswered > 0 ? fill(C.presses, { unanswered: n(x.addToCart.unanswered), presses: n(x.addToCart.presses) }) : C.pressesNone)
    : D.checkoutValuesTitle;
  // S2 slice 1: by the button pressed, most presses not followed first.
  const buttons = x.addToCart?.buttons.length
    ? `<h3>${esc(C.buttons)}</h3><table class="rows"><thead><tr><th>${esc(C.colButton)}</th><th>${esc(C.colPage)}</th>`
      + `<th>${esc(C.colPresses)}</th><th>${esc(C.colNotFollowedShort)}</th></tr></thead><tbody>`
      + x.addToCart.buttons.map((b) => `<tr><td>${esc(b.button)}</td><td>${esc(b.kind)}</td><td>${n(b.presses)}</td><td>${n(b.unanswered)}</td></tr>`).join('')
      + '</tbody></table>' : '';
  const buttonsNote = x.addToCart?.buttons.length ? `${C.buttonsNote}${x.addToCart.more ? ` ${C.buttonsMore}` : ''}` : '';
  const amount = (v: number) => v.toLocaleString('en-US');
  const table = values
    ? `<h3>${esc(fill(C.byValue, { currency: values.currency ?? '' }))}</h3><table class="rows"><thead><tr><th>${esc(C.colValue)}</th>`
      + `<th>${esc(C.colCheckouts)}</th><th>${esc(C.colOrders)}</th><th>${esc(C.colRate)}</th></tr></thead><tbody>`
      + values.buckets.slice(0, BANDS_IN_REVIEW).map((b) => `<tr><td>${esc(b.to === null ? `${amount(b.from)}+` : `${amount(b.from)}–${amount(b.to)}`)}</td><td>${n(b.checkouts)}</td>`
        + `<td>${n(b.orders)}</td><td>${b.orderRate === null ? '—' : esc(pct(b.orderRate))}</td></tr>`).join('')
      + '</tbody></table>' : '';
  const ask = teach ? `<p class="note small">${esc(fill(C.askAi, x.window))}</p>` : '';
  const cards = buttons && table ? `<div class="grid" style="grid-template-columns: 1.35fr 1fr; gap: 16px"><div class="card">${buttons}</div><div class="card">${table}</div></div>`
    : `<div class="card" style="margin-top: 14px">${buttons}${table}</div>`;
  // The notes that read each table, under the cards, so the cards hold only their tables.
  const notes = [buttonsNote, table ? C.read : ''].filter(Boolean).map((t) => `<p class="note small">${esc(t)}</p>`).join('');
  return frame({ eyebrow: C.title, kind: 'leak', title, said: c.said, note: c.note, foot: c.foot, mark: c.mark, body: `${window(x.window)}${buttons || table ? cards : ''}${notes}${ask}` });
}

/** S2: the errors visitors hit (the tool's list, its order, its all-time counts said as such). None: no page. */
function errorsSection(rows: ErrorRow[] | null | undefined, from: string, to: string, c: Ctx, teach: boolean): string {
  if (!rows || rows.length === 0) return '';
  const E = REVIEWS.errors;
  const top = rows[0]!;
  const title = fill(D.errorsTitle, { people: n(top.people), error: top.title.length > 70 ? `${top.title.slice(0, 69)}…` : top.title });
  return frame({ eyebrow: E.title, kind: 'broken', title, said: c.said, note: c.note, foot: c.foot, mark: c.mark,
    body: `<p class="note small">${esc(fill(E.note, { from, to }))}</p><div class="card" style="margin-top: 14px">`
      + `<table><thead><tr><th>${esc(E.colError)}</th><th>${esc(E.colFirst)}</th><th>${esc(E.colPeople)}</th><th>${esc(E.colBuying)}</th></tr></thead><tbody>`
      + rows.map((r) => `<tr><td class="path">${esc(r.title)}</td><td>${esc(r.firstSeen)}</td><td>${n(r.people)}</td><td>${n(r.buyingVisits)}</td></tr>`).join('')
      + `</tbody></table></div><p class="note">${esc(E.fix)}</p>` + (teach ? `<p class="note small">${esc(fill(E.askAi, { from, to }))}</p>` : '') });
}

/** S3: Google's own numbers (or how to add them) and the rivals the SEO room scored; nothing stored: no page. */
function searchSection(s: SearchFacts | null | undefined, many: string, c: Ctx, teach: boolean): string {
  if (!s) return ''; // every other case has a line the reader can act on: connect Search Console, find rivals
  const S = REVIEWS.search;
  const g = s.google;
  const google = g ? fill(S.google, { from: g.from, to: g.to, clicks: n(g.clicks), impressions: n(g.impressions),
    prevClicks: g.prevClicks === null ? '—' : n(g.prevClicks), prevImpressions: g.prevImpressions === null ? '—' : n(g.prevImpressions) })
    : s.console === 'waiting' ? S.waiting : S.connect;
  const fs = s.fromSearch;
  const visits = s.countingBegan ? fill(S.fromSearchNotCounted, { ...s.window, day: s.countingBegan })
    : fs ? (fs.results === null ? fill(S.fromSearchVisits, { ...s.window, visits: n(fs.visits) })
    : fill(S.fromSearch, { ...s.window, visits: n(fs.visits), results: n(fs.results), many })) : '';
  const rivals = s.rivals.length === 0 ? `<p class="note">${esc(S.noRivals)}</p>`
    : `<div class="card" style="margin-top: 12px"><h3 style="margin-top: 0">${esc(S.rivals)}</h3><table class="rows"><thead><tr><th>${esc(S.colRival)}</th><th>${esc(S.colShared)}</th><th>${esc(S.colTop3)}</th></tr></thead><tbody>`
      + s.rivals.map((r) => `<tr><td class="path">${esc(r.domain)}</td><td>${n(r.shared)} of ${n(r.of)}</td><td>${n(r.top3)}</td></tr>`).join('')
      + `</tbody></table></div>` + (s.scoredAt ? `<p class="note small">${esc(fill(S.basis, { day: s.scoredAt.slice(0, 10) }))}</p>` : '');
  const title = g ? fill(D.searchTitle, { clicks: n(g.clicks), prev: g.prevClicks === null ? '—' : n(g.prevClicks) }) : S.title;
  return frame({ eyebrow: S.title, title, said: c.said, note: c.note, foot: c.foot, mark: c.mark,
    body: `<p class="note">${esc(google)}</p>` + (visits ? `<p class="note">${esc(visits)}</p>` : '') + `<p class="note small">${esc(S.ownWindow)}</p>${rivals}`
      + (teach ? `<p class="note small">${esc(S.askAi)}</p>` : '') });
}

/** S5: the stored phone pictures of the named pages, on their own page, with what they do and do not show. */
function shotsPage(rows: PageRow[], shots: Record<string, string>, eyebrow: string, c: Ctx): string {
  const shown = rows.filter((r) => shots[r.path]);
  if (shown.length === 0) return '';
  return frame({ eyebrow, kind: 'leak', title: D.shotsTitle, note: c.note, foot: c.foot, mark: c.mark,
    body: `<div class="shots">${shown.map((r) => `<figure><div class="phone"><img src="${esc(shots[r.path]!)}" alt="${esc(fill(REVIEWS.pageItems.shotCaption, { path: r.path }))}"></div>`
      + `<figcaption>${esc(fill(REVIEWS.pageItems.shotCaption, { path: r.path }))}</figcaption></figure>`).join('')}</div>`
      + `<p class="note small">${esc(REVIEWS.pageItems.shotNote)}</p>` });
}

/** S9: the pages the last review of the same kind named, checked again against these days' judgement. */
function recheckSection(prev: ReviewFacts['previous'], pages: PageFacts | null, c: Ctx): string {
  if (!prev || prev.below.length === 0 || !pages) return '';
  const K = REVIEWS.recheck;
  const now = (path: string) => (pages.below.some((r) => r.path === path) ? K.still : pages.judgedPaths.includes(path) ? K.cleared : K.unjudged);
  const still = prev.below.filter((path) => now(path) === K.still).length;
  return frame({ eyebrow: K.title, kind: 'win', title: fill(D.recheckTitle, { still: n(still), named: n(prev.below.length) }), note: c.note, foot: c.foot, mark: c.mark,
    body: `<p class="note small">${esc(fill(K.window, { from: prev.from, to: prev.to }))}</p><div class="card" style="margin-top: 14px">`
      + `<table><thead><tr><th>${esc(K.colPage)}</th><th>${esc(K.colNow)}</th></tr></thead><tbody>`
      + prev.below.map((path) => `<tr><td class="path">${esc(path)}</td><td>${esc(now(path))}</td></tr>`).join('')
      // "Fixed / Still open / New": pages below their kind now that the last review did not name.
      + pages.below.filter((r) => !prev.below.includes(r.path)).map((r) => `<tr><td class="path">${esc(r.path)}</td><td>${esc(K.new)}</td></tr>`).join('')
      + '</tbody></table></div>' });
}

export function reviewHtml(facts: ReviewFacts, madeOn: Date): string {
  const { review, site } = facts;
  // [removed when published: a note that named a real site or a private business detail]
  // "Began" is the day the site was added (workspaces.created_at, the date rule's own day), which can come before the
  // tag's first event; a window starting ON that day still compares (the boundary, tested).
  const before = new Date(Date.parse(review.from) - daysIn(review.from, review.to) * DAY_MS).toISOString().slice(0, 10);
  const fresh = (fig: Fig): Fig => (site.added && before < site.added ? { ...fig, previous: undefined } : fig);
  const headline = { ...facts.headline, visits: fresh(facts.headline.visits), result: fresh(facts.headline.result), rate: fresh(facts.headline.rate) };
  // G11: under the site's white-label card the review carries the agency's brand and nothing of Convertlyft's, so
  // the lines that teach our MCP ("Ask your AI") and the last page are left out.
  const brand = facts.brand ?? null;
  const teach = brand === null;
  const primary = brand?.primary ?? BRAND_BLUE;
  const accent = brand?.accent ?? 'hsl(210, 98%, 34%)';
  const words = resultWords(facts);
  const days = daysIn(review.from, review.to);
  const window = fill(REVIEWS.pdf.window, { from: review.from, to: review.to });
  const { visits, result, rate } = headline;
  const rateShow = (r: number) => (r > 0 ? `${rateLine(Math.round(1 / r), words.did)} (${pct(r)})` : pct(r));
  const floor = Math.ceil((VISITS_FLOOR_PER_30_DAYS * days) / 30);
  const money = days >= MONEY_DAYS;
  const underFloor = visits.state === 'ok' && (visits.value ?? 0) < floor;
  // S1, the tracking gate: no visits at all is the tag, not the site; say so instead of judging nothing.
  const noVisits = visits.state === 'ok' && visits.value === 0;
  const surge = visits.state === 'ok' && result.state === 'ok' && visits.value !== undefined && visits.previous !== undefined
    && result.value !== undefined && result.previous !== undefined && visits.previous >= SURGE.minBefore
    && visits.value >= SURGE.times * visits.previous && result.value <= result.previous
    ? Math.round((visits.value / visits.previous) * 10) / 10 : null;
  const title = site.host ?? site.name;
  // Home's own labels for the same figures (composeKpi's home slots), so the review and Home name them alike.
  const label = (key: keyof typeof headline.labels): string => headline.labels[key];
  const ctx = (said?: string): Ctx => ({
    foot: `${title} · ${window}`, mark: mark(brand), said,
    note: esc(`${window} · ${REVIEWS.pdf.counted}`) + (teach ? `<br>${esc(fill(REVIEWS.pdf.askAi, { results: words.many, from: review.from, to: review.to }))}` : ''),
  });
  const base = ctx();
  const found = findingsOf(facts, words, money);

  const kpi = (fig: Fig, l: string, show: (v: number) => string) => `<div><div class="big">${esc(fig.state === 'ok' && fig.value !== undefined ? show(fig.value) : '—')}</div><div class="small">${esc(l)}</div></div>`;
  const pctOnly = (r: number) => pct(r);
  const notes = (!noVisits && underFloor ? `<p class="note blunt">${esc(fill(REVIEWS.pdf.coverFloor, { visits: n(visits.value ?? 0), floor: n(floor) }))}</p>` : '')
    + (surge === null ? '' : `<p class="note blunt">${esc(fill(REVIEWS.pdf.surge, { times: String(surge) }))}</p>`)
    + (money ? '' : `<p class="note small">${esc(REVIEWS.pdf.worthLater)}</p>`);
  const screens = facts.cover ?? {};
  // No stored screen of the site: the cover lists what is inside instead, in the order the pages come.
  const inside = [D.shortEyebrow, facts.visitors?.totals.visits ? REVIEWS.visitors.title : '', ...found.map((f) => f.title),
    facts.checkout && (facts.checkout.notMeasured || facts.checkout.addToCart || (money && facts.checkout.values)) ? REVIEWS.checkout.title : '',
    facts.errors?.length ? REVIEWS.errors.title : '', facts.search ? REVIEWS.search.title : '',
    found.length ? D.actionsEyebrow : ''].filter(Boolean).slice(0, 9);
  const cover = `<section class="page cover"><div class="left">${brand?.logo ? `<img class="logo" src="${esc(brand.logo)}" alt="${esc(brand.name ?? '')}">` : mark(brand)}`
    + `<div class="eyebrow">${esc(fill(D.coverEyebrow, { kind: REVIEWS.kinds[review.kind], window }))}</div><h1>${esc(title)}</h1>`
    + `<p class="line">${esc(fill(D.coverLine, { did: words.did }))}</p>`
    + `<div class="kpis">${kpi(visits, label('visits'), n)}${kpi(result, label('result'), n)}${kpi(rate, label('result_rate'), pctOnly)}</div>${notes}`
    + `<p class="made">${esc(fill(D.made, { day: madeOn.toISOString().slice(0, 10) }))}${brand?.name ? ` · ${esc(fill(REVIEWS.pdf.preparedBy, { name: brand.name }))}` : ''}</p></div>`
    + `<div class="right">${screens.desk ? `<div class="shot desk"><img src="${esc(screens.desk)}" alt=""></div>` : ''}`
    + (screens.desk || screens.phone ? '' : `<div class="inside"><div class="eyebrow">${esc(D.insideTitle)}</div><ol>${inside.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></div>`)
    + `${screens.phone ? `<div class="phone" style="top: ${screens.desk ? 200 : 60}px; width: ${screens.desk ? 200 : 270}px"><img src="${esc(screens.phone)}" alt=""></div>` : ''}</div></section>`;

  const shortTitle = found.length === 0 ? D.shortTitleNone : found.length === 1 ? D.shortTitleOne : fill(D.shortTitleMany, { count: n(found.length) });
  const changes = found.length === 0 ? `<p class="note">${esc(D.shortNone)}</p>`
    : `<table><thead><tr><th>#</th><th>${esc(D.colChange)}</th><th>${esc(D.colWorth)}</th><th>${esc(D.colWho)}</th></tr></thead><tbody>${changeRows(found, money)}</tbody></table>`;
  const short = frame({ eyebrow: D.shortEyebrow, title: shortTitle, note: base.note, foot: base.foot, mark: base.mark,
    body: `<div class="grid" style="grid-template-columns: 300px 1fr"><div style="display: grid; gap: 12px">`
      + `${tile(label('visits'), visits, n, days)}${tile(label('result'), result, n, days)}${tile(label('result_rate'), rate, rateShow, days, 'blue')}</div>`
      + `<div class="card">${changes}</div></div>`
      + (noVisits ? `<p class="note blunt">${esc(REVIEWS.pdf.noVisits)}</p>` : underFloor ? `<p class="note blunt">${esc(REVIEWS.pdf.needMore)}</p>` : '') });

  const actions = found.length === 0 ? '' : frame({ eyebrow: D.actionsEyebrow, title: D.actionsTitle, note: base.note, foot: base.foot, mark: base.mark,
    body: `<div class="card" style="margin-top: 18px"><table><thead><tr><th>#</th><th>${esc(D.colChange)}</th><th>${esc(D.colWho)}</th><th>${esc(D.colCheck)}</th></tr></thead>`
      + `<tbody>${actionRows(found)}</tbody></table></div>` });
  // G11: the page that teaches our MCP is ours alone; a white-labelled review ends at what to do next.
  const asks = [fill(REVIEWS.pdf.askAi, { results: words.many, from: review.from, to: review.to }),
    facts.visitors ? fill(REVIEWS.visitors.askAi, facts.visitors.window) : '',
    facts.pages ? fill(REVIEWS.pageItems.askAi, facts.pages.window) : '',
    facts.checkout && !facts.checkout.notMeasured ? fill(REVIEWS.checkout.askAi, facts.checkout.window) : '',
    facts.errors?.length ? fill(REVIEWS.errors.askAi, { from: review.from, to: review.to }) : '',
    facts.search ? REVIEWS.search.askAi : ''].filter(Boolean);
  const mcp = teach ? frame({ eyebrow: D.mcpEyebrow, title: D.mcpTitle, note: base.note, foot: base.foot, mark: base.mark,
    body: asks.map((q) => `<div class="q">${esc(q.replace(/^Ask your AI: /, ''))}</div>`).join('') }) : '';

  const pagesFrom = (key: 'visitors' | 'pages' | 'checkout' | 'errors' | 'search') => ctx(facts.said?.[key]);
  const body = cover + short
    + visitorsSection(facts.visitors, words, pagesFrom('visitors'), teach)
    + found.map((f, i) => findingPage(f, i + 1, base)).join('')
    + pagesSection(facts.pages, words, pagesFrom('pages'), teach, money, facts.shots ?? {})
    + checkoutSection(facts.checkout, pagesFrom('checkout'), teach, money)
    + errorsSection(facts.errors, review.from, review.to, pagesFrom('errors'), teach)
    + searchSection(facts.search, words.many, pagesFrom('search'), teach)
    + recheckSection(facts.previous ?? null, facts.pages, base)
    + actions + mcp;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} · ${esc(REVIEWS.kinds[review.kind])}</title>`
    + `<style>${deckCss(primary, accent, PAGE)}</style></head><body>${numberPages(body)}</body></html>`;
}
