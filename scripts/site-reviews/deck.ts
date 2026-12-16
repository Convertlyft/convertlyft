/**
 * CVL-519 — the v4 deck's look, live and made for every site (owner, 28 Oct: "the same V4 deck is what I want LIVE,
 * [removed when published: a note that named a real site or a private business detail]
 * (Schibsted Grotesk and JetBrains Mono, embedded, because the printer fetches nothing), its tokens, the page frame
 * (an eyebrow, the conclusion as the title, a footnote, the foot with the mark and the page number), the dark cover
 * with the site's own screens, the chain of reasoning (saw → compared → why → ruled out → worth → fix → check), the
 * evidence tags and the numbered badges. Every word on a page comes from owner-words REVIEWS; nothing here reads data.
 */
import { readFileSync } from 'node:fs';
import { REVIEWS } from '../../packages/db/src/owner-words';

const asset = (rel: string, mime: string): string => `data:${mime};base64,${readFileSync(new URL(rel, import.meta.url)).toString('base64')}`;
let embedded: { sg: string; jbm: string; mark: string } | null = null;
/** Read once, on the first review a process makes. */
const assets = () => (embedded ??= {
  sg: asset('../../apps/web/public/fonts/SchibstedGrotesk-var.woff2', 'font/woff2'),
  jbm: asset('../../apps/web/public/fonts/JetBrainsMono-var.woff2', 'font/woff2'),
  mark: asset('../../Home%20Page/site/assets/icon-512.png', 'image/png'),
});

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** The v4 blue, written as the review has always written it, so a white-label card's colour replaces exactly this. */
export const BRAND_BLUE = 'hsl(210, 98%, 42%)';

/** The v4 tokens and parts. `primary` / `accent` are the white-label card's colours when it has them (G11). */
export function deckCss(primary: string, accent: string, page: { width: number; height: number }): string {
  const { sg, jbm } = assets();
  return `@font-face { font-family: "Schibsted Grotesk"; src: url(${sg}) format("woff2"); font-weight: 100 900; }
@font-face { font-family: "JetBrains Mono"; src: url(${jbm}) format("woff2"); font-weight: 100 900; }
:root { --brand: ${primary}; --accent: ${accent}; --brand50: hsl(210, 100%, 95%); --brand100: hsl(210, 100%, 90%); --ink: hsl(220, 30%, 10%);
  --mute: hsl(220, 12%, 36%); --faint: hsl(220, 10%, 46%); --line: hsl(220, 15%, 86%); --lines: hsl(220, 15%, 92%); --bg: hsl(210, 20%, 99%);
  --paper: hsl(220, 35%, 97%); --win: hsl(120, 59%, 30%); --winbg: hsl(120, 45%, 93%); --leak: hsl(45, 91%, 25%); --leakbg: hsl(45, 95%, 92%);
  --leakbar: hsl(45, 90%, 45%); --broken: hsl(0, 90%, 30%); --brokenbg: hsl(0, 80%, 95%); --grey: hsl(220, 10%, 78%); }
@page { size: ${page.width}px ${page.height}px; margin: 0; }
* { box-sizing: border-box; margin: 0; }
body { font-family: "Schibsted Grotesk", ui-sans-serif, system-ui, Arial, sans-serif; color: var(--ink); background: var(--bg); -webkit-font-smoothing: antialiased; }
/* min-height, not height: a page with more to say runs onto the next PDF page rather than losing its foot. */
.page { width: ${page.width}px; min-height: ${page.height}px; padding: 52px 64px 96px; position: relative; page-break-after: always; background: var(--bg); }
.page:last-child { page-break-after: auto; }
.brand { height: 6px; background: ${primary}; position: absolute; top: 0; left: 0; right: 0; }
.logo { position: absolute; top: 34px; right: 64px; max-height: 48px; max-width: 200px; }
.eyebrow { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: ${accent}; font-weight: 600; }
.eyebrow.leak { color: var(--leak); } .eyebrow.win { color: var(--win); } .eyebrow.broken { color: var(--broken); }
h1 { font-size: 34px; font-weight: 650; letter-spacing: -.02em; line-height: 1.15; margin-top: 10px; max-width: 1100px; }
h2 { font-size: 15px; font-weight: 600; color: var(--mute); margin-bottom: 10px; }
h3 { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--faint); font-weight: 600; margin: 14px 0 6px; }
.grid { display: grid; gap: 22px; margin-top: 20px; } .card > h3:first-child { margin-top: 0; }
.card { background: #fff; border: 1px solid var(--line); border-radius: 6px; padding: 16px 20px; }
.card.leak { background: var(--leakbg); border-color: hsl(45, 80%, 80%); } .card.win { background: var(--winbg); border-color: hsl(120, 35%, 80%); }
.card.broken { background: var(--brokenbg); border-color: hsl(0, 60%, 85%); } .card.blue { background: var(--brand50); border-color: var(--brand100); }
.big { font-size: 40px; font-weight: 650; letter-spacing: -.03em; line-height: 1.05; } .big.small-n { font-size: 26px; }
.big.leak { color: var(--leak); } .big.win { color: var(--win); } .big.blue { color: var(--brand); } .big.broken { color: var(--broken); }
.small { font-size: 13px; color: var(--mute); line-height: 1.45; margin-top: 6px; }
.note { font-size: 14.5px; line-height: 1.45; max-width: 1080px; margin-top: 8px; }
.note.small { font-size: 13px; color: var(--mute); margin-top: 8px; }
.said { font-size: 14.5px; line-height: 1.45; max-width: 1120px; margin-top: 10px; }
.blunt { background: var(--leakbg); color: var(--leak); border-radius: 6px; padding: 12px 16px; }
.tag { display: inline-block; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 10.5px; padding: 3px 7px; border-radius: 4px; background: var(--paper);
  color: var(--mute); border: 1px solid var(--line); letter-spacing: .03em; vertical-align: middle; }
.tag.est { background: var(--leakbg); color: var(--leak); border-color: hsl(45, 80%, 80%); } .tag.meas { background: var(--brand50); color: var(--brand); border-color: var(--brand100); }
.tag.nm { background: var(--paper); color: var(--faint); }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--faint); text-align: left;
  padding: 7px 8px; border-bottom: 1px solid var(--line); font-weight: 500; }
tbody th { font-family: inherit; font-size: 14px; letter-spacing: 0; text-transform: none; color: var(--ink); font-weight: 600; }
td { padding: 8px 8px; border-bottom: 1px solid var(--lines); vertical-align: top; line-height: 1.35; }
td.path { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12.5px; word-break: break-all; }
table.rows td { padding: 4px 8px; font-size: 13px; } table.rows th { padding: 5px 8px; }
.num { display: inline-flex; width: 24px; height: 24px; border-radius: 50%; background: var(--leakbar); color: var(--ink); font-size: 12.5px; font-weight: 650;
  align-items: center; justify-content: center; }
.chain { font-size: 13.5px; line-height: 1.38; } .chain .st { position: relative; padding: 0 0 10px 96px; }
.chain .st::before { content: ''; position: absolute; left: 80px; top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--grey); }
.chain .st::after { content: ''; position: absolute; left: 83.5px; top: 14px; bottom: -3px; width: 1px; background: var(--line); }
.chain .st:last-child::after { display: none; }
.chain .st.w::before { background: var(--leakbar); } .chain .st.f::before { background: var(--win); } .chain .st.c::before { background: var(--brand); }
.chain .lb { position: absolute; left: 0; top: 1px; width: 76px; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 10px; letter-spacing: .08em; color: var(--faint); }
.chain .m { font-size: 11.5px; color: var(--mute); margin-top: 2px; }
/* Stored captures are full pages: a frame shows the first screen only (a phone 390 × 844, a desktop 1280 × 800), as a visitor first sees it. */
.phone { border: 6px solid #111; border-radius: 22px; overflow: hidden; background: #fff; aspect-ratio: 390 / 844; }
.shot { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; background: #fff; aspect-ratio: 1280 / 800; }
.phone img, .shot img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.shots { display: flex; gap: 28px; margin-top: 18px; } .shots figure { margin: 0; width: 180px; } .shots figcaption { font-size: 12px; color: var(--faint); margin-top: 6px; }
svg.bars { display: block; margin-top: 6px; }
.q { font-size: 15px; padding: 10px 14px; border: 1px solid var(--line); border-radius: 6px; background: #fff; margin-top: 8px; }
.fn { position: absolute; left: 64px; right: 64px; bottom: 50px; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 10.5px; line-height: 1.5; color: var(--faint);
  border-top: 1px solid var(--lines); padding-top: 7px; }
.foot { position: absolute; left: 64px; right: 64px; bottom: 22px; display: flex; justify-content: space-between; align-items: center;
  font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; color: var(--faint); }
.mark { display: flex; align-items: center; gap: 8px; font-family: "Schibsted Grotesk", sans-serif; font-weight: 650; font-size: 15px; color: var(--ink); }
.mark img { width: 20px; height: 20px; border-radius: 5px; }
.cover { padding: 0; background: hsl(222, 28%, 9%); color: #fff; }
.cover .left { position: absolute; left: 0; top: 0; bottom: 0; width: 600px; padding: 52px 64px; display: flex; flex-direction: column; }
.cover .right { position: absolute; left: 600px; right: 0; top: 0; bottom: 0; background: hsl(220, 25%, 16%); }
.cover .eyebrow { color: hsl(210, 100%, 78%); margin-top: auto; } .cover h1 { font-size: 46px; color: #fff; margin-top: 14px; }
.cover .line { font-size: 17px; color: hsl(220, 15%, 82%); line-height: 1.45; margin-top: 14px; }
.cover .kpis { display: flex; gap: 32px; margin-top: 30px; } .cover .kpis .big { color: #fff; font-size: 38px; } .cover .kpis .small { color: hsl(220, 15%, 72%); }
.cover .made { font-size: 12px; color: hsl(220, 15%, 72%); margin-top: 30px; } .cover .mark { color: #fff; }
.cover .blunt { margin-top: 18px; font-size: 13px; } .cover .note.small { color: hsl(220, 15%, 72%); }
.cover .desk { position: absolute; left: 30px; top: 70px; width: 500px; transform: rotate(-1.5deg); }
.cover .right .phone { position: absolute; right: 50px; width: 200px; }
.cover .inside { position: absolute; left: 64px; right: 64px; top: 140px; } .cover .inside .eyebrow { margin: 0 0 18px; }
.cover .inside ol { list-style: none; padding: 0; counter-reset: i; }
.cover .inside li { counter-increment: i; font-size: 17px; line-height: 1.35; color: hsl(220, 15%, 88%); padding: 9px 0 9px 44px; position: relative; border-top: 1px solid hsl(220, 20%, 24%); }
.cover .inside li::before { content: counter(i, decimal-leading-zero); position: absolute; left: 0; top: 11px; font-family: "JetBrains Mono", monospace; font-size: 12px; color: hsl(210, 100%, 78%); }`;
}

/** The mark in the foot and on the cover: the agency's under a white-label card (never ours, G11), else Convertlyft's. */
export function mark(brand: { name: string | null; logo: string | null } | null): string {
  if (brand) return brand.logo ? `<span class="mark"><img src="${esc(brand.logo)}" alt="${esc(brand.name ?? '')}"></span>` : `<span class="mark">${esc(brand.name ?? '')}</span>`;
  return `<span class="mark"><img src="${assets().mark}" alt="">${esc(REVIEWS.deck.markName)}</span>`;
}

/** One page: eyebrow, the conclusion as the title, the body, a footnote, and the foot (mark · line · page number). */
export function frame(o: { eyebrow: string; kind?: '' | 'leak' | 'win' | 'broken'; title: string; body: string; note?: string; foot: string; mark: string; said?: string }): string {
  return `<section class="page"><div class="brand"></div><div class="eyebrow ${o.kind ?? ''}">${esc(o.eyebrow)}</div><h1>${esc(o.title)}</h1>`
    + `${o.said ? `<p class="said">${esc(o.said)}</p>` : ''}${o.body}`
    + `${o.note ? `<div class="fn">${o.note}</div>` : ''}<div class="foot">${o.mark}<span>${esc(o.foot)} · <span class="pno"></span></span></div></section>`;
}

/** Numbers the pages in order: the cover is page 1, as in the v4 deck. */
export const numberPages = (html: string): string => { let no = 1; return html.replace(/<span class="pno"><\/span>/g, () => String(++no)); };

export type TagKind = 'est' | 'meas' | 'nm';
export const tag = (k: TagKind): string => `<span class="tag ${k}">${esc(REVIEWS.deck.tags[k])}</span>`;

/** The chain of reasoning; a step without words is left out (WHY without the writer's checked words, for one). */
export function chain(steps: Array<{ label: string; body?: string; cls?: '' | 'w' | 'f' | 'c'; meta?: string }>): string {
  return `<div class="chain">${steps.filter((s) => s.body).map((s) => `<div class="st ${s.cls ?? ''}"><div class="lb">${esc(s.label)}</div>${s.body}`
    + `${s.meta ? `<div class="m">${esc(s.meta)}</div>` : ''}</div>`).join('')}</div>`;
}

/** What it had beside what was expected, as two bars (an inline SVG; nothing fetched). */
export function pairSvg(had: number, expected: number, labels: { had: string; expected: string }): string {
  const max = Math.max(had, expected, 1); const W = 230; const bar = (v: number) => Math.max(2, Math.round((v / max) * W));
  const show = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `<svg class="bars" width="${W + 160}" height="70" viewBox="0 0 ${W + 160} 70" role="img" aria-label="${esc(`${labels.had} / ${labels.expected}`)}">`
    + `<text x="0" y="17" font-size="12" fill="hsl(220,12%,36%)">${esc(labels.had)}</text><rect x="90" y="4" width="${bar(had)}" height="18" rx="3" fill="hsl(45,90%,45%)"/>`
    + `<text x="${96 + bar(had)}" y="18" font-size="12" font-family="JetBrains Mono, monospace">${esc(show(had))}</text>`
    + `<text x="0" y="55" font-size="12" fill="hsl(220,12%,36%)">${esc(labels.expected)}</text><rect x="90" y="42" width="${bar(expected)}" height="18" rx="3" fill="hsl(220,10%,78%)"/>`
    + `<text x="${96 + bar(expected)}" y="56" font-size="12" font-family="JetBrains Mono, monospace">${esc(show(expected))}</text></svg>`;
}
