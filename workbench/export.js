// The table on screen as text to take away: a CSV file for sample data, or tab-separated
// text for the clipboard. Live numbers are never written to a file on this computer,
// so there is no CSV of live data; the clipboard is offered instead.
import { DIM, MEASURES } from './defs.js';
import * as F from './format.js';

export const LIVE_NO_FILE = 'Export CSV is off for live data: live numbers are never saved to a file on this computer. Copy the table instead; it goes to the clipboard only.';

/** The first `cap` rows of a long table, and the row of the rest after them: it is never cut off with the long tail. */
export const firstRows = (table, cap) => [...table.slice(0, cap).filter((r) => !r.gap), ...(table.at(-1)?.gap ? [table.at(-1)] : [])];

/** A file may be written only for sample data. */
export const canExport = (model) => model?.source === 'sample';

/** The answer's rows, headed by the question and the exact days it answered. One revenue column per currency, never added. */
export function tableText(model, sep = ',') {
  const v = model.view, grouped = v.group.length > 0, live = model.source === 'live';
  const curs = model.measures.includes('revenue') ? model.currencies : [], aovs = model.measures.includes('aov') ? model.currencies : [];
  // With compare on, the change of the measure on screen, as on screen: a rate in points, the rest in percent.
  const rate = v.measure === 'rate', cmp = !!model.prev;
  const moved = (r) => { const d = r.prev ? F.change(v.measure, F.num(v.measure, r.m), F.num(v.measure, r.prev)) : null; return d == null ? '' : (d * 100).toFixed(rate ? 2 : 1); };
  const changeHead = cmp ? [`Change in ${MEASURES.find((m) => m.key === v.measure).label.toLowerCase()} (${rate ? 'pts' : '%'})`] : [];
  const head = [...(grouped ? v.group.map((k) => DIM[k].label) : ['Period']), 'Users', 'Visits', 'Events', 'Converted users', 'Conversion rate', ...curs.map((c) => `Revenue ${c}`), ...aovs.map((c) => `Average order ${c}`), ...changeHead, 'Data'];
  const amount = (m, c) => m.byCurrency.find(([x]) => x === c)?.[1].toFixed(2) ?? '';
  const avg = (m, c) => { const x = m.byCurrency.find(([y]) => y === c); return x && x[2] ? (x[1] / x[2]).toFixed(2) : ''; };
  const lines = model.table.map((r) => [...(r.gap ? (grouped ? r.values : [r.label]) : grouped ? r.values : [r.t.full]), r.m.users, r.m.visits, r.m.events, r.m.converted, r.m.rate ?? '', ...curs.map((c) => amount(r.m, c)), ...aovs.map((c) => avg(r.m, c)), ...(cmp ? [moved(r)] : []), live ? `live, ${model.site.name}` : 'sample']);
  const about = [`Question: ${model.question}`, `${F.dayIso(model.from, model.days?.zone)} to ${F.dayIso(model.to - 1, model.days?.zone)} (${model.days?.zone || 'UTC'})`];
  const stamp = [F.asOfLine(model.asOf)]; // CVL-994 A5: its own row, so the question row keeps its shape
  const cell = sep === ',' ? (x) => (/[",\n]/.test(String(x)) ? `"${String(x).replaceAll('"', '""')}"` : x) : (x) => String(x).replace(/[\t\n]/g, ' ');
  return [about, stamp, head, ...lines].map((l) => l.map(cell).join(sep)).join('\n');
}
