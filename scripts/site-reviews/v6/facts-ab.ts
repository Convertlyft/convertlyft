/**
 * CVL-583 v6 — the facts of parts A (can we trust the numbers) and B (who came, and from where). Each is read from one
 * answer at one path, or worked out from facts already read; a read that failed adds nothing, and the part says so.
 */
import { answerRows, daysWords, fmt, label, path, type FactBook } from './facts';

// [removed when published: a note that named a real site or a private business detail]
const pct1 = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: v > 0 && v < 0.1 ? 2 : 1 })}%`;

const DEVICES: Record<string, string> = { desktop: 'Computers', phone: 'Phones', mobile: 'Phones', tablet: 'Tablets', unrecorded: 'devices not recorded' };

export function partA(b: FactBook): void {
  const { W, B } = b.g.windows; const w = daysWords(W.from, W.to); const p = daysWords(B.from, B.to);
  b.read('a', 'tag_state', 'install', 'state', 'the tag’s state now', 'measured');
  b.read('a', 'tag_last_event', 'install', 'last_event_at', 'when the tag last sent an event', 'measured');
  const last = b.get('tag_last_event');
  // A timestamp prints as the owner reads it: "30 Oct, 01:24 UTC".
  if (last && typeof last.value === 'string' && !Number.isNaN(Date.parse(last.value))) { const d = new Date(last.value); last.display = `last event ${d.getUTCDate()} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}, ${d.toISOString().slice(11, 16)} UTC`; }
  // CVL-737 slice 1: production's install answer has no last-day event count, so tag_events_24h is not read.
  b.read('a', 'recordings_7d', 'install', 'replays.recordings_last_7_days', 'recordings of visits in the last 7 days', 'measured', (v) => fmt.count(v, 'recording', 'recordings'));
  for (const [k, days, kpi] of [['w', w, 'kpi_w'], ['b', p, 'kpi_b']] as const) {
    // CVL-649 S5.2: cvl_kpi answers its public figures (each read as its value; an absent one adds nothing).
    b.read('a', `visits_${k}`, kpi, 'kpis.sessions', `visits, ${days}`, 'measured', (v) => fmt.count(v, 'visit', 'visits'));
    b.read('a', `results_${k}`, kpi, 'kpis.converted_sessions', `visits that ended in a sale, enquiry or sign-up, ${days}`, 'measured', label.results(b));
    b.read('a', `rate_${k}`, kpi, 'kpis.conversion', `share of visits that ended in a result, ${days}`, 'measured', (v) => `${pct1(v * 100)} of visits with ${/^[aeiou]/.test(b.result) ? 'an' : 'a'} ${b.result}`);
  }
  b.read('a', 'orders_total_w', 'kpi_w', 'orders.total', `orders the shop reported, ${w}`, 'measured', (v) => fmt.count(v, 'order', 'orders'));
  b.read('a', 'orders_no_visit_w', 'kpi_w', 'orders.without_visit', `orders with no visit tied to them, ${w}`, 'measured', (v) => fmt.count(v, 'order', 'orders'));
  const def = answerRows(b.g, 'explain_w', 'figures').findIndex((f) => f.figure === 'converted_sessions');
  if (def >= 0) b.read('a', 'result_definition', 'explain_w', `figures[${def}].definition`, 'how the site’s result is counted', 'measured');
  // Funnels whose steps wait for events the site never sent count nobody: wiring, not a leak.
  answerRows(b.g, 'funnels', 'funnels').slice(0, 8).forEach((f, i) => {
    b.read('a', `funnel${i}_name`, 'funnels', `funnels[${i}].name`, 'a funnel’s name', 'measured');
    const unknown = b.read('a', `funnel${i}_unknown`, `funnel_${i}_w`, 'unknown_events', 'events this funnel waits for that the site has never sent', 'measured');
    if (unknown) unknown.display = `events never sent: ${unknown.display}`;
    b.read('a', `funnel${i}_first_w`, `funnel_${i}_w`, 'steps[0].visits', `visits at this funnel’s first step, ${w}`, 'measured', (v) => fmt.count(v, 'visit', 'visits'));
  });
  // Devices now and before: a jump of first visits on one device that never act is the base to clean first.
  for (const [k, days] of [['w', w], ['b', p]] as const) {
    answerRows(b.g, `traffic_device_${k}`, 'rows').slice(0, 4).forEach((r, i) => {
      const key = String(r.key); const on = ` on ${DEVICES[key] ?? key}`;
      b.read('a', `device_${key}_visits_${k}`, `traffic_device_${k}`, `rows[${i}].visits`, `visits on ${key}, ${days}`, 'measured', label.visits(on));
      b.read('a', `device_${key}_results_${k}`, `traffic_device_${k}`, `rows[${i}].converted`, `visits with a result on ${key}, ${days}`, 'measured', label.results(b, on));
      b.read('a', `device_${key}_new_${k}`, `traffic_device_${k}`, `rows[${i}].new_share`, `share of first visits on ${key}, ${days}`, 'measured', label.firsts(on));
      b.read('a', `device_${key}_engaged_${k}`, `traffic_device_${k}`, `rows[${i}].engaged_ms_median`, `median engaged time on ${key}, ${days}`, 'measured', label.engaged(on));
    });
  }
  answerRows(b.g, 'traffic_country_w', 'rows').slice(0, 6).forEach((r, i) => {
    b.read('a', `country${i}`, 'traffic_country_w', `rows[${i}].key`, 'a country visits came from', 'measured');
    b.read('a', `country${i}_visits`, 'traffic_country_w', `rows[${i}].visits`, `visits from that country, ${w}`, 'measured', label.visits(` from ${String(r.key)}`));
    b.read('a', `country${i}_new`, 'traffic_country_w', `rows[${i}].new_share`, `share of first visits from that country, ${w}`, 'measured', label.firsts(` from ${String(r.key)}`));
  });
  // Pages by how their type is known (confirmed by the owner, estimated from the address, waiting for the owner).
  ((b.g.answers.page_types?.summary?.by_status ?? []) as Array<{ status: string }>).forEach((s, i) => {
    b.read('a', `page_types_${s.status}`, 'page_types', `summary.by_status[${i}].pages`, `pages whose type is ${s.status.replace(/_/g, ' ')}`, 'measured', (v) => fmt.count(v, 'page', 'pages'));
    b.read('a', `page_types_${s.status}_views`, 'page_types', `summary.by_status[${i}].views`, `page views of those pages, ${w}`, 'measured', (v) => fmt.count(v, 'view', 'views'));
  });
  answerRows(b.g, 'connections', 'connections').forEach((c, i) => {
    b.read('a', `conn${i}_provider`, 'connections', `connections[${i}].provider`, 'a connected account', 'measured');
    b.read('a', `conn${i}_state`, 'connections', `connections[${i}].state`, 'its state', 'measured');
  });
}

export function partB(b: FactBook): void {
  const { W, B } = b.g.windows; const w = daysWords(W.from, W.to); const p = daysWords(B.from, B.to);
  const before = new Map(answerRows(b.g, 'traffic_source_b', 'rows').map((r, i) => [String(r.key), i]));
  answerRows(b.g, 'traffic_source_w', 'rows').slice(0, 8).forEach((r, i) => {
    const key = String(r.key); const from = ` from ${String(r.label ?? key)}`;
    b.read('b', `src_${key}_label`, 'traffic_source_w', `rows[${i}].label`, 'a traffic source', 'measured');
    b.read('b', `src_${key}_visits_w`, 'traffic_source_w', `rows[${i}].visits`, `visits from this source, ${w}`, 'measured', label.visits(from));
    b.read('b', `src_${key}_results_w`, 'traffic_source_w', `rows[${i}].converted`, `visits from this source with a result, ${w}`, 'measured', label.results(b, from));
    b.read('b', `src_${key}_new_w`, 'traffic_source_w', `rows[${i}].new_share`, `share of first visits from this source, ${w}`, 'measured', label.firsts(from));
    b.read('b', `src_${key}_engaged_w`, 'traffic_source_w', `rows[${i}].engaged_ms_median`, `median engaged time from this source, ${w}`, 'measured', label.engaged(from));
    const j = before.get(key);
    if (j !== undefined) b.read('b', `src_${key}_visits_b`, 'traffic_source_b', `rows[${j}].visits`, `visits from this source, ${p}`, 'measured', label.visits(from));
  });
  answerRows(b.g, 'traffic_landing_page_w', 'rows').slice(0, 8).forEach((r, i) => {
    b.read('b', `land${i}_path`, 'traffic_landing_page_w', `rows[${i}].key`, 'a landing page', 'measured');
    b.read('b', `land${i}_visits`, 'traffic_landing_page_w', `rows[${i}].visits`, `visits that started on that page, ${w}`, 'measured', (v) => fmt.count(v, 'visit', 'visits'));
    b.read('b', `land${i}_results`, 'traffic_landing_page_w', `rows[${i}].converted`, `of those, visits with a result, ${w}`, 'measured', label.results(b));
    b.read('b', `land${i}_engaged`, 'traffic_landing_page_w', `rows[${i}].engaged_ms_median`, `median engaged time on those visits, ${w}`, 'measured', label.engaged());
  });
  answerRows(b.g, 'page_conversions_src_paid_w', 'pages').slice(0, 6).forEach((r, i) => {
    b.read('b', `paid_land${i}_path`, 'page_conversions_src_paid_w', `pages[${i}].path`, 'a page paid-ad visits landed on', 'measured');
    b.read('b', `paid_land${i}_visits`, 'page_conversions_src_paid_w', path('pages', i, 'sessions'), `paid-ad visits that landed there, ${w}`, 'measured', (v) => fmt.count(v, 'visit', 'visits'));
    b.read('b', `paid_land${i}_results`, 'page_conversions_src_paid_w', `pages[${i}].purchase_sessions`, `of those, visits that bought, ${w}`, 'measured', (v) => fmt.count(v, 'visit that bought', 'visits that bought'));
  });
  answerRows(b.g, 'attribution_w', 'models').forEach((m, i) => {
    const model = String(m.model);
    (Array.isArray(m.rows) ? m.rows : []).slice(0, 4).forEach((r: Record<string, unknown>, j: number) => {
      b.read('b', `credit_${model}_${j}_channel`, 'attribution_w', `models[${i}].rows[${j}].channel`, `a channel, as the ${model.replace(/_/g, ' ')} model shares out results`, 'estimated');
      b.read('b', `credit_${model}_${j}_results`, 'attribution_w', path(path('models', i, 'rows'), j, 'conversions'), `results credited to it, ${w} (Estimate: a credit rule, not a count)`, 'estimated', (v) => fmt.n(v, 1));
    });
  });
}
