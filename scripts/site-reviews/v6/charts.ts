/**
 * CVL-583 v6 — now-against-before bars with room for the plain label ("Typed or bookmarked (direct)") and short rows,
 * so a chart and one item share a page. Same tokens as v5's charts.
 */
import { esc } from '../deck';

const BLUE = 'hsl(210, 98%, 42%)';
const GREY = 'hsl(220, 10%, 78%)';
const INK = 'hsl(220, 30%, 10%)';
const MUTE = 'hsl(220, 12%, 36%)';
const mono = 'font-family="JetBrains Mono, monospace"';
const SHADE = 'hsl(210, 100%, 95%)';
const n = (x: number): string => x.toLocaleString('en-US', { maximumFractionDigits: 1 });

export function pairsCompact(rows: Array<{ label: string; now: number; before: number }>, legend: { now: string; before: string }, width = 1100): string {
  const rowH = 25; const L = 230; const W = width - L - 80; const height = rows.length * rowH + 24;
  const max = Math.max(...rows.flatMap((r) => [r.now, r.before]), 1);
  const w = (v: number) => Math.max(v > 0 ? 2 : 0, (v / max) * W);
  return `<svg class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${legend.now} / ${legend.before}`)}">`
    + `<rect x="${L}" y="2" width="12" height="9" fill="${BLUE}"/><text x="${L + 18}" y="10" font-size="11.5" fill="${MUTE}">${esc(legend.now)}</text>`
    + `<rect x="${L + 140}" y="2" width="12" height="9" fill="${GREY}"/><text x="${L + 158}" y="10" font-size="11.5" fill="${MUTE}">${esc(legend.before)}</text>`
    + rows.map((r, i) => {
      const y = 20 + i * rowH;
      return `<text x="${L - 8}" y="${y + 12}" font-size="12" fill="${INK}" text-anchor="end">${esc(r.label)}</text>`
        + `<rect x="${L}" y="${y}" width="${w(r.now)}" height="11" rx="2" fill="${BLUE}"/><text x="${L + w(r.now) + 5}" y="${y + 10}" font-size="10.5" ${mono}>${n(r.now)}</text>`
        + `<rect x="${L}" y="${y + 13}" width="${w(r.before)}" height="7" rx="2" fill="${GREY}"/><text x="${L + w(r.before) + 5}" y="${y + 20}" font-size="9.5" fill="${MUTE}" ${mono}>${n(r.before)}</text>`;
    }).join('') + '</svg>';
}

/**
 * Search Console by day: times shown as bars, clicks as a line on its own scale, the review's days shaded.
 * Days with no row are drawn as zero (Google showed nothing that day, or its capture has no row).
 */
export function trendSvg(days: Array<{ day: string; clicks: number; impressions: number }>, shade: { from: string; to: string },
  labels: { shown: string; clicks: string }, width = 1100, height = 230): string {
  if (!days.length) return '';
  const from = Date.parse(`${days[0]!.day}T00:00:00Z`); const to = Date.parse(`${days.at(-1)!.day}T00:00:00Z`);
  const count = Math.round((to - from) / 86_400_000) + 1;
  const byDay = new Map(days.map((d) => [d.day, d]));
  const all = Array.from({ length: count }, (_, i) => {
    const day = new Date(from + i * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, clicks: 0, impressions: 0 };
  });
  const L = 46; const R = 46; const T = 28; const B = 28; const W = width - L - R; const H = height - T - B;
  const maxI = Math.max(...all.map((d) => d.impressions), 1); const maxC = Math.max(...all.map((d) => d.clicks), 1);
  const bw = W / count; const x = (i: number) => L + i * bw;
  const s0 = all.findIndex((d) => d.day >= shade.from); let s1 = -1; all.forEach((d, i) => { if (d.day <= shade.to) s1 = i; });
  const shadeRect = s0 >= 0 && s1 >= s0 ? `<rect x="${x(s0)}" y="${T}" width="${(s1 - s0 + 1) * bw}" height="${H}" fill="${SHADE}"/>` : '';
  const bars = all.map((d, i) => `<rect x="${(x(i) + bw * 0.15).toFixed(1)}" y="${(T + H - (d.impressions / maxI) * H).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${((d.impressions / maxI) * H).toFixed(1)}" fill="${GREY}"/>`).join('');
  const line = all.map((d, i) => `${i ? 'L' : 'M'}${(x(i) + bw / 2).toFixed(1)},${(T + H - (d.clicks / maxC) * H).toFixed(1)}`).join('');
  const tick = (i: number, anchor: string) => `<text x="${x(i) + bw / 2}" y="${height - 8}" font-size="11" fill="${MUTE}" text-anchor="${anchor}" ${mono}>${esc(all[i]!.day)}</text>`;
  return `<svg class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${labels.shown} / ${labels.clicks}`)}">`
    + shadeRect + bars + `<path d="${line}" fill="none" stroke="${BLUE}" stroke-width="2"/>`
    + `<line x1="${L}" y1="${T + H}" x2="${L + W}" y2="${T + H}" stroke="${GREY}"/>`
    + `<text x="${L - 6}" y="${T + 4}" font-size="11" fill="${MUTE}" text-anchor="end" ${mono}>${n(maxI)}</text>`
    + `<text x="${L + W + 6}" y="${T + 4}" font-size="11" fill="${BLUE}" ${mono}>${n(maxC)}</text>`
    + `<text x="${L - 6}" y="${T + H}" font-size="11" fill="${MUTE}" text-anchor="end" ${mono}>0</text>`
    + tick(0, 'start') + tick(Math.floor(count / 2), 'middle') + tick(count - 1, 'end')
    + `<rect x="${L}" y="4" width="12" height="10" fill="${GREY}"/><text x="${L + 18}" y="13" font-size="12" fill="${MUTE}">${esc(labels.shown)}</text>`
    // The Clicks legend after the long "Times shown on Google (impressions)" label, never on top of it.
    + `<rect x="${L + 40 + labels.shown.length * 6.6}" y="8" width="16" height="3" fill="${BLUE}"/><text x="${L + 62 + labels.shown.length * 6.6}" y="13" font-size="12" fill="${MUTE}">${esc(labels.clicks)}</text>`
    + '</svg>';
}

/** The funnel: one bar per step, its count, and the share of the step before that went on. */
export function funnelSvg(steps: Array<{ label: string; visits: number; before: number | null }>, words: { wentOn: string; before: string }, width = 1100): string {
  const rowH = 34; const L = 230; const W = width - L - 260; const height = steps.length * rowH + 8;
  const max = Math.max(...steps.map((s) => s.visits), 1);
  // A square-root scale, so a step of 19 next to one of 5,811 is still a bar you can see; the counts are printed.
  const w = (v: number) => (v > 0 ? Math.max(3, Math.sqrt(v / max) * W) : 0);
  return `<svg class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="funnel">`
    + steps.map((s, i) => {
      const y = 4 + i * rowH; const prev = steps[i - 1];
      const share = prev && prev.visits > 0 ? `${words.wentOn.replace('{share}', `${n((s.visits / prev.visits) * 100)}%`)}` : '';
      const before = s.before === null ? '' : `${words.before} ${n(s.before)}`;
      return `<text x="${L - 10}" y="${y + 19}" font-size="13" fill="${INK}" text-anchor="end">${esc(s.label)}</text>`
        + `<rect x="${L}" y="${y + 4}" width="${w(s.visits)}" height="22" rx="3" fill="${BLUE}"/>`
        + `<text x="${L + w(s.visits) + 8}" y="${y + 20}" font-size="13" font-weight="650" ${mono}>${n(s.visits)}</text>`
        + `<text x="${L + W + 70}" y="${y + 14}" font-size="11" fill="${MUTE}">${esc(share)}</text>`
        + `<text x="${L + W + 70}" y="${y + 28}" font-size="11" fill="${MUTE}" ${mono}>${esc(before)}</text>`;
    }).join('') + '</svg>';
}

/** Linking sites at each stored snapshot, as columns. */
export function columnsSvg(points: Array<{ label: string; value: number }>, width = 420, height = 170): string {
  if (!points.length) return '';
  const T = 22; const B = 26; const H = height - T - B; const cw = Math.min(70, (width - 20) / points.length - 18);
  const max = Math.max(...points.map((p) => p.value), 1);
  return `<svg class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="linking sites">`
    + points.map((p, i) => {
      const x = 10 + i * (cw + 18); const h = Math.max(2, (p.value / max) * H);
      return `<rect x="${x}" y="${T + H - h}" width="${cw}" height="${h}" rx="3" fill="${i === points.length - 1 ? BLUE : GREY}"/>`
        + `<text x="${x + cw / 2}" y="${T + H - h - 6}" font-size="12" text-anchor="middle" font-weight="650" ${mono}>${n(p.value)}</text>`
        + `<text x="${x + cw / 2}" y="${height - 8}" font-size="10.5" fill="${MUTE}" text-anchor="middle" ${mono}>${esc(p.label)}</text>`;
    }).join('') + '</svg>';
}
