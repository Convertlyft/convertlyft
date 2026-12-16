/**
 * CVL-583 v6 — the whole-site performance report as HTML, in the v4/v5 deck's look (deck.ts). It renders a V6Spec:
 * page 1 is the three numbers that matter and the three actions to do first, then one part per owner question (can we
 * trust the numbers, who came, what they did, where they struggled, will people find us), then THE PLAN in the
 * planning-improvements order (measurement → repairs → the biggest leak → new traffic), then the appendices: which
 * skills were applied and what was read. Every sentence and figure arrives in the spec, already checked; this file
 * only lays them out.
 */
import { BRAND_BLUE, deckCss, esc, frame, mark, numberPages } from '../deck';

export const PAGE = { width: 1280, height: 720 } as const;

export type Stage = 'measurement' | 'repair' | 'leak' | 'supply';
export type Worth = { kind: 'measured' | 'not_measured'; sentence: string };
export interface Item {
  title: string; stage: Stage; seen: string; compared: string; why: string; worth: Worth;
  fix: { step: string; who: string; size: string }; check: string; skill: string;
}
export type Block =
  | { type: 'items'; items: Item[] }
  | { type: 'checks'; rows: Array<{ status: 'ok' | 'attention' | 'broken' | 'not_measured'; label: string; detail: string }> }
  | { type: 'chart'; svg: string; caption?: string }
  | { type: 'table'; head: string[]; rows: string[][]; right?: number[]; small?: boolean; widths?: string[] }
  | { type: 'bullets'; title?: string; rows: string[] };
export interface SpecPage { eyebrow: string; title: string; kind?: '' | 'leak' | 'win' | 'broken'; blocks: Block[]; note?: string }
export interface PlanRow { stage: Stage; change: string; evidence: string; worth: Worth; who: string; size: string; check: string }
export interface V6Spec {
  host: string; window: string; madeOn: string;
  /** "Site report" (monthly) or "Weekly site report". */
  label?: string;
  cover: { line: string; numbers: Array<{ value: string; label: string; sub: string }>; actions: Array<{ title: string; why: string }> };
  parts: Array<{ key: string; name: string; pages: SpecPage[] }>;
  plan: { onSite: PlanRow[]; gettingPeople: PlanRow[]; first: { title: string; why: string } };
  skills: Array<{ name: string; applied: string; why: string }>;
  reads: Array<{ tool: string; called: string; data: string; used: string }>;
  foot: string;
}

const STAGE: Record<Stage, string> = { measurement: 'Measure first', repair: 'Repair', leak: 'Biggest leak', supply: 'New visitors' };
const WORTH: Record<Worth['kind'], string> = { measured: 'Measured', not_measured: 'Not measured' };
const STATUS = { ok: ['✓', 'win'], attention: ['!', 'warn'], broken: ['✕', 'leak'], not_measured: ['–', 'mute'] } as const;

const CSS = `.chart { display: block; } .two { display: grid; gap: 26px; margin-top: 14px; }
.items { display: grid; gap: 12px; margin-top: 12px; } .item { border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; background: #fff; }
.item h3 { margin: 0 0 6px; font-size: 15.5px; text-transform: none; letter-spacing: 0; font-family: inherit; color: var(--ink); } .item .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 16px; }
.item .lb { font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: var(--faint); margin-bottom: 1px; }
.item .tx { font-size: 12.2px; line-height: 1.38; } .chip { display: inline-block; font-size: 10.5px; padding: 1px 7px; border-radius: 10px; margin-left: 6px; vertical-align: 2px; font-weight: 600; }
.chip.measurement { background: hsl(265, 70%, 94%); color: hsl(265, 50%, 38%); } .chip.repair { background: hsl(0, 80%, 94%); color: hsl(0, 60%, 40%); }
.chip.leak { background: hsl(35, 90%, 90%); color: hsl(30, 70%, 32%); } .chip.supply { background: hsl(210, 90%, 93%); color: hsl(210, 70%, 34%); }
.chip.w-measured { background: hsl(150, 50%, 90%); color: hsl(150, 50%, 26%); }
.chip.w-not_measured { background: hsl(220, 15%, 92%); color: hsl(220, 12%, 40%); }
table.checks { margin-top: 10px; } table.checks td { font-size: 13px; padding: 6px 8px; vertical-align: top; }
.item .tx, table td { overflow-wrap: anywhere; } .st { font-weight: 700; width: 22px; text-align: center; }
.st.win { color: var(--win); } .st.warn { color: hsl(35, 90%, 40%); } .st.leak { color: var(--leak); } .st.mute { color: var(--faint); }
table.rows td, table.rows th { font-size: 12.5px; padding: 5px 8px; } table.rows.small td, table.rows.small th { font-size: 10.6px; padding: 2.5px 6px; }
td.r, th.r { text-align: right; } ul.plain { padding-left: 18px; margin-top: 8px; } ul.plain li { font-size: 13.5px; line-height: 1.42; margin-top: 5px; }
h3.sub { margin: 4px 0 4px; font-size: 14px; } .pshot { margin: 8px 0 0; } .pshot .scr { overflow: hidden; border: 1px solid var(--line); border-radius: 10px; } .pshot img { display: block; width: 100%; } .cap { font-size: 11px; color: var(--faint); margin-top: 4px; }
table.plan td { font-size: 11.6px; padding: 5px 7px; vertical-align: top; line-height: 1.33; } table.plan th { font-size: 10.5px; padding: 4px 7px; }
.first { margin-top: 14px; padding: 10px 14px; border-left: 4px solid ${BRAND_BLUE}; background: hsl(210, 100%, 97%); font-size: 14px; }
.cover .acts { position: absolute; left: 56px; right: 56px; top: 110px; } .cover .acts ol { list-style: none; padding: 0; counter-reset: i; margin: 14px 0 0; }
.cover .acts li { counter-increment: i; padding: 12px 0 12px 46px; position: relative; border-top: 1px solid hsl(220, 20%, 24%); }
.cover .acts li::before { content: counter(i, decimal-leading-zero); position: absolute; left: 0; top: 14px; font-family: "JetBrains Mono", monospace; font-size: 13px; color: hsl(210, 100%, 78%); }
.cover .acts b { display: block; font-size: 17px; color: #fff; line-height: 1.3; } .cover .acts span { display: block; font-size: 13px; color: hsl(220, 15%, 78%); margin-top: 4px; line-height: 1.4; }`;

function block(b: Block): string {
  switch (b.type) {
    case 'items': return `<div class="items">${b.items.map(item).join('')}</div>`;
    case 'checks': return `<table class="checks"><tbody>${b.rows.map((r) => `<tr><td class="st ${esc((STATUS[r.status] ?? STATUS.not_measured)[1])}">${esc((STATUS[r.status] ?? STATUS.not_measured)[0])}</td><td><b>${esc(r.label)}</b></td><td>${esc(r.detail)}</td></tr>`).join('')}</tbody></table>`;
    case 'chart': return `<div style="margin-top: 10px">${b.svg}${b.caption ? `<div class="cap">${esc(b.caption)}</div>` : ''}</div>`;
    case 'table': return `<table class="rows${b.small ? ' small' : ''}" style="margin-top: 10px${b.widths ? '; table-layout: fixed; width: 100%' : ''}">${b.widths ? `<colgroup>${b.widths.map((w) => `<col style="width: ${w}">`).join('')}</colgroup>` : ''}<thead><tr>${b.head.map((h, i) => `<th${b.right?.includes(i) ? ' class="r"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>`
      + b.rows.map((r) => `<tr>${r.map((c, i) => `<td${b.right?.includes(i) ? ' class="r"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
    case 'bullets': return `${b.title ? `<h3 class="sub">${esc(b.title)}</h3>` : ''}<ul class="plain">${b.rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
  }
}

function item(i: Item): string {
  const cell = (label: string, text: string) => `<div><div class="lb">${esc(label)}</div><div class="tx">${esc(text)}</div></div>`;
  return `<div class="item"><h3>${esc(i.title)}<span class="chip ${esc(i.stage)}">${esc(STAGE[i.stage] ?? '')}</span><span class="chip w-${esc(i.worth.kind)}">${esc(WORTH[i.worth.kind] ?? '')}</span></h3><div class="grid">`
    + cell('What we saw', i.seen) + cell('Compared with', i.compared) + cell('Why', i.why)
    + cell('What it is worth', i.worth.sentence) + cell(`Fix · ${i.fix.who} · ${i.fix.size}`, i.fix.step) + cell('How the next review checks it', i.check) + '</div></div>';
}

function planTable(rows: PlanRow[], start: number): string {
  // Fixed widths, so a row's height follows its text (paginated by it below).
  return `<table class="plan rows" style="margin-top: 8px; table-layout: fixed; width: 100%"><colgroup><col style="width: 4%"><col style="width: 26%"><col style="width: 24%"><col style="width: 20%"><col style="width: 8%"><col style="width: 18%"></colgroup><thead><tr><th>#</th><th>Change</th><th>What we saw · compared with</th><th>Worth</th><th>Who · size</th><th>How the next review checks it</th></tr></thead><tbody>`
    + rows.map((r, i) => `<tr><td><span class="num">${start + i}</span></td><td><b>${esc(r.change)}</b><br><span class="chip ${esc(r.stage)}" style="margin: 3px 0 0">${esc(STAGE[r.stage] ?? '')}</span></td>`
      + `<td>${esc(r.evidence)}</td><td><span class="chip w-${esc(r.worth.kind)}" style="margin: 0 0 2px">${esc(WORTH[r.worth.kind] ?? '')}</span><br>${esc(r.worth.sentence)}</td><td>${esc(r.who)} · ${esc(r.size)}</td><td>${esc(r.check)}</td></tr>`).join('')
    + '</tbody></table>';
}

/** A skill's folder name as an owner reads it: "improving-page-speed" → "Improving page speed". */
const CASED: Record<string, string> = { seo: 'SEO', webmcp: 'WebMCP', ux: 'UX', ui: 'UI', cro: 'CRO', convertlyft: 'Convertlyft', ai: 'AI' };
export const skillName = (slug: string): string => slug.split('-').map((w, i) => CASED[w] ?? (i ? w : w[0]!.toUpperCase() + w.slice(1))).join(' ');
/** Rows to pages by what each costs (its lines), at most `budget` a page. */
const chunksBy = <T>(xs: T[], cost: (x: T) => number, budget: number): T[][] => xs.reduce<T[][]>((out, x) => {
  const last = out.at(-1); if (last && last.reduce((s, y) => s + cost(y), 0) + cost(x) <= budget) last.push(x); else out.push([x]); return out;
}, []);

export function reportHtmlV6(s: V6Spec): string {
  const base = { foot: s.foot, mark: mark(null) };
  const page = (p: SpecPage) => frame({ eyebrow: p.eyebrow, title: p.title, kind: p.kind ?? '', body: p.blocks.map(block).join(''), note: p.note ? esc(p.note) : undefined, ...base });
  const kpi = (n: { value: string; label: string; sub: string }) => `<div><div class="big">${esc(n.value)}</div><div class="small">${esc(n.label)}</div><div class="small" style="font-size: 11px; max-width: 250px">${esc(n.sub)}</div></div>`;
  const cover = `<section class="page cover"><div class="left">${mark(null)}<div class="eyebrow">${esc(`${s.label ?? 'Site report'} · ${s.window}`)}</div><h1>${esc(s.host)}</h1>`
    + `<p class="line">${esc(s.cover.line)}</p><div class="kpis" style="flex-wrap: wrap; gap: 22px 30px">${s.cover.numbers.map(kpi).join('')}</div>`
    + `<p class="made">${esc(`Made ${s.madeOn} from this site's own Convertlyft data, read only.`)}</p></div>`
    + `<div class="right"><div class="acts"><div class="eyebrow">Do these three first</div><ol>${s.cover.actions.map((a) => `<li><b>${esc(a.title)}</b><span>${esc(a.why)}</span></li>`).join('')}</ol></div></div></section>`;
  const parts = s.parts.flatMap((p) => p.pages.map((pg) => page({ ...pg, eyebrow: `${p.key.toUpperCase()} · ${p.name}${pg.eyebrow ? ` · ${pg.eyebrow}` : ''}` })));
  // A plan row is as tall as its longest cell in lines (each column's characters a line at its fixed width, a chip a
  // line): a page holds about 28, less 5 on the last side for "Do first", which closes the plan on whichever side has rows.
  const lines = (r: PlanRow) => 0.7 + Math.max(1 + Math.ceil(r.change.length / 46), Math.ceil(r.evidence.length / 42), 1 + Math.ceil(r.worth.sentence.length / 34), Math.ceil(r.check.length / 31));
  const sides = [[s.plan.onSite, 'On your site', 'what to change, in order'], [s.plan.gettingPeople, 'Getting people to your site', 'what to do, in order']] as const;
  const lastSide = s.plan.gettingPeople.length ? 1 : 0;
  const planPages = sides.flatMap(([rows, name, what], side) => {
    const pages = chunksBy([...rows], lines, side === lastSide ? 23 : 28); let n = 1;
    return pages.map((rs, i) => {
      const first = side === lastSide && i === pages.length - 1 ? `<div class="first"><b>Do first: ${esc(s.plan.first.title)}</b><br>${esc(s.plan.first.why)}</div>` : '';
      const body = planTable(rs, n) + first; n += rs.length;
      return frame({ eyebrow: `F · The plan · ${name}`, title: i ? `${name}, continued` : `${name}: ${what}`, body, ...base });
    });
  });
  // A skill's row wraps with its reason (~100 characters a line): a page holds about 18 lines.
  const skills = chunksBy(s.skills, (r) => Math.ceil(Math.max(r.why.length, 1) / 100), 18).map((rows, i) => frame({ eyebrow: 'Appendix · Skills', title: i ? 'Skills, continued' : 'Every skill, and whether it applied to this site', body: block({ type: 'table', head: ['Skill', 'Applied', 'What it fed, or why not'], rows: rows.map((r) => [skillName(r.name), r.applied, r.why]), small: true, widths: ['24%', '12%', '64%'] }), ...base }));
  // A read's row wraps with what it held and where it was used (~90 characters a line): about 22 lines a page.
  const reads = chunksBy(s.reads, (r) => Math.ceil(Math.max(r.used.length + r.data.length, 1) / 90), 22).map((rows, i) => frame({ eyebrow: 'Appendix · What we read', title: i ? 'What we read, continued' : 'Every read in the product, called for this site', body: block({ type: 'table', head: ['Read', 'Called', 'What it held', 'Used in, or why not'], rows: rows.map((r) => [r.tool, r.called, r.data, r.used]), small: true }), ...base }));
  const body = cover + parts.join('') + planPages.join('') + skills.join('') + reads.join('');
  // Nothing may load or run: styles are inline, pictures and fonts data: (Orch review #1802).
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><title>${esc(s.host)} · Site report</title>`
    + `<style>${deckCss(BRAND_BLUE, 'hsl(210, 98%, 34%)', PAGE)}${CSS}</style></head><body>${numberPages(body)}</body></html>`;
}
