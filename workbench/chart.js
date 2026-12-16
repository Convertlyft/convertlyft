// The chart over time: lines drawn from the query's own buckets. Hover or use
// the arrow keys to read a bucket; click or press Enter to open its visits.
import { h, s } from './dom.js';

let last = null;
const watcher = new ResizeObserver(() => last && last.host.isConnected && draw());

/**
 * model: { buckets: [{ short, full }], series: [{ name, color, values, thin, dash, off, names }],
 *          tick(v, top, step), text(v), whole, area, hint, total, steps, fromEnd }
 *   off:     a line taken off from the legend: not drawn, and the axis fits the lines left
 *   names:   per-bucket names for the tooltip (the period before names its own days)
 *   total:   a label for a tooltip row that adds up every line, or null when a sum means nothing
 *   steps:   the label steps, in buckets, a reader counts in; the first that fits is used
 * on:    { open(index) }
 */
export function mountChart(host, model, on) {
  last = { host, model, on };
  watcher.disconnect();
  draw();
  watcher.observe(host);
}

function nice(max, whole) {
  if (!(max > 0)) return { top: whole ? 4 : 1, step: whole ? 1 : 0.25 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  let step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  if (whole) step = Math.max(1, Math.round(step));
  return { step, top: step * Math.ceil(max / step) };
}

function draw() {
  const { host, model, on } = last;
  const W = host.clientWidth, H = host.clientHeight;
  if (W < 80 || H < 80) return;
  const pad = { t: 10, r: 14, b: 26, l: 52 };
  const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
  const n = model.buckets.length;
  const lines = model.series.filter((se) => !se.off);
  const max = Math.max(0, ...lines.flatMap((se) => se.values.filter((v) => v != null)));
  const { top, step } = nice(max, model.whole);
  const x = (i) => pad.l + (n === 1 ? pw / 2 : (i / (n - 1)) * pw);
  const y = (v) => pad.t + ph - (v / top) * ph;

  const root = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });

  for (let k = 0; k <= Math.round(top / step); k++) {
    const v = k * step;
    root.append(
      s('line', { class: 'grid', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }),
      s('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, model.tick(v, top, step)),
    );
  }

  // Bucket labels in one even step a reader counts in (every day, every 7 days), the smallest
  // that leaves room between labels. Counted back from the newest bucket, so it is always named;
  // hours count on from the first, so they land on round hours.
  const room = (k) => n === 1 || (k * pw) / (n - 1) >= 84;
  const steps = model.steps || [1];
  let every = steps.find(room);
  if (every == null) { const big = steps[steps.length - 1]; every = big; while (!room(every)) every += big; }
  const marks = [];
  if (model.fromEnd) for (let i = n - 1; i >= 0; i -= every) marks.unshift(i);
  else for (let i = 0; i < n; i += every) marks.push(i);
  for (const i of marks) {
    root.append(s('text', { x: x(i), y: H - 6, 'text-anchor': n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }, model.buckets[i].short));
  }

  // Draw the last series first so the first one sits on top.
  for (const se of [...lines].reverse()) {
    let d = '', pen = false;
    se.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    if (model.area && se === model.series[0] && n > 1 && se.values.every((v) => v != null)) {
      root.append(s('path', { class: 'area', d: `${d}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`, style: `fill:${se.color}` }));
    }
    if (n === 1) {
      if (se.values[0] != null) root.append(s('circle', { class: 'dot', cx: x(0), cy: y(se.values[0]), r: 4, style: `fill:${se.color}` }));
    } else {
      root.append(s('path', { class: `line${se.thin ? ' thin' : ''}${se.dash ? ' dash' : ''}`, d, style: `stroke:${se.color}` }));
    }
  }

  const cross = s('line', { class: 'cross', y1: pad.t, y2: pad.t + ph, visibility: 'hidden' });
  const dots = lines.map((se) => s('circle', { class: 'dot', r: 4, style: `fill:${se.color}`, visibility: 'hidden' }));
  root.append(cross, ...dots);
  const tip = h('div', { class: 'tip', hidden: true });
  host.replaceChildren(root, tip);

  let at = -1;
  const hide = () => {
    at = -1;
    cross.setAttribute('visibility', 'hidden');
    dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
    tip.hidden = true;
  };
  const showAt = (i) => {
    at = i;
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    const rows = [];
    lines.forEach((se, k) => {
      const v = se.values[i];
      dots[k].setAttribute('visibility', v == null ? 'hidden' : 'visible');
      if (v == null) return;
      dots[k].setAttribute('cx', x(i));
      dots[k].setAttribute('cy', y(v));
      rows.push({ v, el: h('div', { class: 'tip-row' },
        h('span', { class: `key${se.dash ? ' dash' : ''}`, style: `--c:${se.color}` }),
        h('strong', { class: 'num' }, model.text(v)),
        h('span', {}, se.names?.[i] ?? se.name)) });
    });
    rows.sort((a, b) => b.v - a.v); // biggest first, as the eye reads the lines from the top
    // The total adds up every line, shown or not, so it is the whole bucket.
    const all = model.series.map((se) => se.values[i]).filter((v) => v != null);
    const total = model.total && model.series.length > 1 && all.length
      ? h('div', { class: 'tip-row tip-total' }, h('span', { class: 'key none' }), h('strong', { class: 'num' }, model.text(all.reduce((a, b) => a + b, 0))), h('span', {}, model.total))
      : '';
    tip.replaceChildren(
      h('div', { class: 'tip-head' }, model.buckets[i].full),
      ...(rows.length ? rows.map((r) => r.el) : [h('div', { class: 'tip-row' }, 'No value in this bucket')]),
      total,
      model.hint ? h('div', { class: 'tip-hint' }, model.hint) : null,
    );
    tip.hidden = false;
    const left = x(i) + 14 + tip.offsetWidth > W - 4 ? x(i) - 14 - tip.offsetWidth : x(i) + 14;
    tip.style.left = `${Math.max(4, left)}px`;
  };

  host.onpointermove = (e) => {
    const px = e.clientX - host.getBoundingClientRect().left;
    if (px < pad.l - 12 || px > W - pad.r + 12) return hide();
    showAt(Math.min(n - 1, Math.max(0, n === 1 ? 0 : Math.round(((px - pad.l) / pw) * (n - 1)))));
  };
  host.onpointerleave = hide;
  host.onblur = hide;
  host.onclick = () => { if (at >= 0) on.open(at); };
  host.onkeydown = (e) => {
    if (e.key === 'ArrowRight') showAt(Math.min(n - 1, at + 1));
    else if (e.key === 'ArrowLeft') showAt(Math.max(0, at < 0 ? n - 1 : at - 1));
    else if (e.key === 'Home') showAt(0);
    else if (e.key === 'End') showAt(n - 1);
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) on.open(at);
    else if (e.key === 'Escape') hide();
    else return;
    e.preventDefault();
  };
}
