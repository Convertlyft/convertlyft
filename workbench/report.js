// CVL-994 A6: a client report from the Notebook. One project's entries, oldest first, as one dated report a client
// can be given: totals only, each figure with its days, its denominator and where it was read. Never visitor-level
// data: no user lists or ids, and ids or email addresses typed into a note are masked. No link back into the
// workbench. The workbench writes no file of it: it is a page to print (serve.mjs /report), text (wb report) and JSON.
import { DIM } from './defs.js';
import { parseSteps, stepLabel } from './funnel.js';
import { split } from './project.js';
import { parse } from './state.js';
import * as F from './format.js';

// Ids (uuids, Stripe-style ids such as cs_live_…, long letter-and-digit hashes) and email addresses, wherever text
// reaches the report: names, cuts, funnel steps, notes and next steps (Bugs Lead #16).
const mask = (s) => (s == null ? null : String(s)
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id hidden]')
  .replace(/[^\s()<>@,;:"[\]]+@[^\s()<>@,;:"[\]]+\.[a-z]{2,}/gi, '[email hidden]')
  .replace(/\b[a-z]{2,4}_(live|test)_[A-Za-z0-9]{6,}\b/g, '[id hidden]')
  .replace(/\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{20,}\b/g, '[id hidden]'));
const day = (d) => F.dateLong(Date.parse(`${d}T12:00:00Z`));
const stamp = (t) => `${F.dateLong(t)}, ${F.hourShort(t)} UTC`;
const SOURCE = { live: 'Live data, read from the site\'s own database', sample: 'Sample data, invented for trying the workbench' };

/** The report of one project: { title, made_at, entries: [{ kind, name, site, source, days, cuts, figures, steps, text, next_step, saved }] }. */
export function buildReport(notes, { project, siteName = () => null, now = Date.now() }) {
  const mine = notes.filter((n) => split(n.title).project === project).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  if (!mine.length) throw Object.assign(new Error(`No entries in the project "${project}".`), { code: 404 });
  const entries = mine.map((n) => {
    const st = n.question ? parse(n.question) : null;
    const t = n.totals, rate = t && t.users ? (100 * t.converted) / t.users : null;
    return {
      kind: n.kind, name: mask(split(n.title).name),
      site: st?.src === 'live' ? siteName(st.ws) ?? 'the site' : null,
      source: st ? SOURCE[st.src === 'live' ? 'live' : 'sample'] : null,
      days: n.from_date && n.to_date ? `${day(n.from_date)} to ${day(n.to_date)}` : null,
      cuts: (st?.filters ?? []).map((f) => mask(`${DIM[f.dim]?.label ?? f.dim} ${f.op === 'is' ? 'is' : 'is not'} ${f.value}`)),
      figures: t ? [
        `Users: ${F.int(t.users)} (people with at least one visit in these days, each counted once)`,
        `Visits: ${F.int(t.visits)}`,
        `Converted users: ${F.int(t.converted)} of ${F.int(t.users)} users${rate == null ? '' : ` (${rate.toFixed(2)}%)`}`,
      ] : [],
      steps: n.kind === 'funnel' ? parseSteps(n.steps ?? []).map((s) => mask(stepLabel(s))) : null,
      text: n.kind === 'funnel' ? 'The steps of this funnel; its counts were not saved with the entry. Ask for them to be read again for the days you need.' : mask(n.body),
      next_step: mask(n.next_step),
      saved: t ? `Saved ${stamp(Date.parse(n.created_at))}: the figures are as they were then.` : `Written ${stamp(Date.parse(n.created_at))}.`,
    };
  });
  return { title: project, made_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), entries };
}

/** The report as plain text (wb report, the clipboard). */
export function reportText(r) {
  const out = [`Report: ${r.title}`, `Made ${stamp(Date.parse(r.made_at))}. Totals only; no visitor-level data.`];
  for (const e of r.entries) {
    out.push('', e.name);
    if (e.site || e.days) out.push([e.site, e.days].filter(Boolean).join(', '));
    if (e.source) out.push(`Source: ${e.source}.`);
    if (e.cuts.length) out.push(`Only: ${e.cuts.join('; ')}.`);
    for (const f of e.figures) out.push(`- ${f}`);
    if (e.steps) e.steps.forEach((s, i) => out.push(`${i + 1}. ${s}`));
    if (e.text) out.push(e.text);
    if (e.next_step) out.push(`Next step: ${e.next_step}`);
    out.push(e.saved);
  }
  return out.join('\n');
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** The report as a page to read and print. Everything people typed is escaped. */
export function reportHtml(r) {
  const p = (cls, s) => (s ? `<p class="${cls}">${esc(s)}</p>` : '');
  const entry = (e) => `<section><h2>${esc(e.name)}</h2>${p('meta', [e.site, e.days].filter(Boolean).join(', '))}${p('meta', e.source && `Source: ${e.source}.`)}`
    + `${p('meta', e.cuts.length && `Only: ${e.cuts.join('; ')}.`)}${e.figures.length ? `<ul>${e.figures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}`
    + `${e.steps ? `<ol>${e.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}${p('text', e.text)}${p('next', e.next_step && `Next step: ${e.next_step}`)}${p('saved', e.saved)}</section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(r.title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#1f2328;background:#fff;max-width:46rem;margin:2rem auto;padding:0 1rem}h1{font-size:1.5rem;margin:0}
h2{font-size:1.1rem;margin:1.6rem 0 .3rem}.meta,.saved,.made{color:#57606a;margin:.1rem 0}.saved{font-size:.85rem}.next{font-weight:600}ul,ol{margin:.4rem 0}
section{border-top:1px solid #d0d7de;padding-top:.4rem}@media print{body{margin:0}section{break-inside:avoid}}</style></head>
<body><h1>${esc(r.title)}</h1><p class="made">Made ${esc(stamp(Date.parse(r.made_at)))}. Totals only; no visitor-level data.</p>${r.entries.map(entry).join('')}</body></html>`;
}
