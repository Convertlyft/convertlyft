// Rule-based "what to do" items computed from the /analytics payload.
// Every sentence cites the number it comes from; nothing is invented.
// severity: 'win' (green) | 'warn' (amber) | 'broken' (red) | 'info' (neutral)
// Every item carries:
// - `stableKey`: identity of the underlying thing (`kind:path-or-channel`),
//   free of volatile message text and counts, so a range flip that changes
//   which RULE fires for the same thing still matches stored tickets/ignores.
// - `metric` ({ name, value }) where the finding makes a primary numeric
//   claim, so "then vs now" comparisons are programmatic, not string-parsing.
// - `link` ({ page, extra? }) where a page in the app shows the finding's
//   evidence — only where a real target exists, absent otherwise.

import { elementLabel } from '../../../../../packages/db/src/element-label';
import { healthItems } from './healthReport';
import { RESULTS, SOURCES, STUCK } from '../../../../../packages/db/src/owner-words';

// Site health's generator lives in healthReport.js (redesign, app audit
// 2026-09-30); these names stay importable from here for their older readers.
/** The label in brackets when it reads whole (element-label.ts); otherwise nothing. */
const shortLabel = (t) => { const l = elementLabel(t); return l ? ` (${l})` : ''; };

export { SLOW_TAIL_SHARE, VITAL_LIMITS, healthVerdict } from './healthReport';

const rate = (conv, sess) => (sess > 0 ? Math.round((conv / sess) * 100) : 0);

function acquisitionActions(data) {
  const items = [];
  // No cross-channel rate comparisons: an ad clicker and a direct visitor arrive
  // with different intent, so "paid converts better than direct" is not a finding.
  const channels = (data.channels ?? []).filter((c) => c.channel !== 'unknown');
  for (const c of channels) {
    if (c.sessions >= 10 && c.conversions === 0) {
      items.push({
        id: `acq:zero-conv:${c.channel}`,
        stableKey: `acq:zero-conv:${c.channel}`,
        severity: 'warn',
        metric: { name: 'Visits', value: c.sessions },
        text: `${c.channel} brought ${c.sessions} visits and none ${RESULTS.unknown.did} in this range. If this channel costs money, that spend produced nothing measurable.`,
        detail: [
          { name: 'Channel', value: c.channel },
          { name: 'Visits', value: c.sessions },
          { name: RESULTS.unknown.headline, value: 0 },
        ],
      });
    }
    if (c.sessions >= 3 && c.sessions < 20 && rate(c.conversions, c.sessions) >= 50) {
      items.push({
        id: `acq:small-sample:${c.channel}`,
        stableKey: `acq:small-sample:${c.channel}`,
        // A real win, green — the sample-size caveat stays in the same breath.
        severity: 'win',
        metric: { name: RESULTS.unknown.headline, value: c.conversions },
        text: `${c.channel}: ${c.conversions} of ${c.sessions} visits ${RESULTS.unknown.did} — promising, but the sample is too small to conclude anything yet.`,
        detail: [
          { name: 'Channel', value: c.channel },
          { name: 'Visits', value: c.sessions },
          { name: RESULTS.unknown.headline, value: c.conversions },
        ],
      });
    }
  }
  const unknown = (data.channels ?? []).find((c) => c.channel === 'unknown');
  if (unknown && unknown.sessions >= 10) {
    items.push({
      id: 'acq:unattributed',
      stableKey: 'acq:unattributed',
      severity: 'warn',
      metric: { name: `Visits: ${SOURCES.unknown.label}`, value: unknown.sessions },
      text: `${unknown.sessions} visits did not say where they came from — check the tracker's channel rules so these stop landing in "${SOURCES.unknown.label}".`,
      detail: [{ name: `Visits: ${SOURCES.unknown.label}`, value: unknown.sessions }],
    });
  }
  for (const u of data.utm ?? []) {
    if (u.sessions >= 5 && rate(u.conversions, u.sessions) >= 50) {
      items.push({
        id: `acq:utm:${u.source}:${u.campaign ?? ''}`,
        stableKey: `acq:utm:${u.source}:${u.campaign ?? ''}`,
        // "That source is sending buyers" is a win — green chip, caveat kept.
        severity: 'win',
        metric: { name: RESULTS.unknown.headline, value: u.conversions },
        text: `${u.conversions} of ${u.sessions} visits from ${u.source} ${RESULTS.unknown.did}. Small numbers, but that source is sending buyers — worth knowing why they mention you.`,
        detail: [
          { name: 'Source', value: u.source },
          ...(u.campaign ? [{ name: 'Campaign', value: u.campaign }] : []),
          { name: 'Visits', value: u.sessions },
          { name: RESULTS.unknown.headline, value: u.conversions },
        ],
      });
    }
  }
  return items;
}

function behaviorActions(data) {
  const items = [];
  const scroll = data.scroll ?? [];
  const first = scroll[0]?.n ?? 0;
  const last = scroll[scroll.length - 1];
  if (first >= 50 && last?.depth === 100) {
    const pct = Math.round((last.n / first) * 100);
    if (pct <= 25) {
      items.push({
        id: 'behavior:scroll-depth',
        stableKey: 'behavior:scroll-depth',
        severity: 'info',
        metric: { name: 'Share reaching the bottom (%)', value: pct },
        // Scroll data is aggregated across pages — link to the scroll maps
        // without preselecting a path.
        link: { page: 'heatmaps' },
        text: `Only ${pct}% of ${first} scrolling page views reached the bottom. Keep the contact button and prices in the top half of the page — most visitors never see what sits at the end.`,
        detail: [
          { name: 'Scrolling page views', value: first },
          { name: 'Reached the bottom', value: last.n },
          { name: 'Share', value: `${pct}%` },
        ],
      });
    }
  }
  return items;
}

function frictionActions(data) {
  const items = [];
  const friction = data.friction ?? [];
  const ctaWords = /whatsapp|call|contact|book|\+971/i;
  for (const f of friction) {
    // CVL-562 part 2: only the element's own words can name a contact button; a name ("the section #contact") cannot.
    if (f.sampleText && f.sampleQuote !== false && ctaWords.test(f.sampleText) && f.kind === 'dead_click') {
      items.push({
        id: `friction:broken-cta:${f.path}`,
        // Same underlying thing as the plain dead-click rule on this path — a
        // range flip that swaps which rule fires must still match the ticket.
        stableKey: `friction:dead:${f.path}`,
        severity: 'broken',
        metric: { name: STUCK.dead_click, value: f.n },
        link: { page: 'friction' },
        // CVL-388 S11 plain title: the button's own label when it is short, never cut mid-word.
        text: `People pressed a contact button or link on ${f.path}${shortLabel(f.sampleText)} ${f.n} time${f.n > 1 ? 's' : ''} and nothing happened. Check the link.`,
        detail: [
          { name: 'Page', value: f.path },
          { name: 'Clicked element (sample)', value: f.sampleText },
          { name: STUCK.dead_click, value: f.n },
        ],
      });
    }
  }
  const topDead = friction.filter(
    (f) => f.kind === 'dead_click' && f.n >= 10 && !items.some((i) => i.id === `friction:broken-cta:${f.path}`),
  );
  for (const f of topDead) {
    items.push({
      id: `friction:dead:${f.path}`,
      stableKey: `friction:dead:${f.path}`,
      severity: 'warn',
      metric: { name: STUCK.dead_click, value: f.n },
      link: { page: 'friction' },
      text: `${f.sampleQuote === false && f.sampleText ? f.sampleText.slice(0, 50) : `"${(f.sampleText ?? 'a block').slice(0, 50)}…"`} on ${f.path} was clicked ${f.n} times and did nothing. People read it as a button — make it interactive or visibly static.`,
      detail: [
        { name: 'Page', value: f.path },
        ...(f.sampleText ? [{ name: 'Clicked element (sample)', value: f.sampleText }] : []),
        { name: STUCK.dead_click, value: f.n },
      ],
    });
  }
  const rage = friction.filter((f) => f.kind === 'rageclick' && f.n >= 3);
  for (const f of rage) {
    items.push({
      id: `friction:rage:${f.path}`,
      stableKey: `friction:rage:${f.path}`,
      severity: 'warn',
      metric: { name: STUCK.rageclick, value: f.n },
      link: { page: 'friction' },
      text: `${f.n} rage clicks on ${f.path} — someone clicked repeatedly and nothing responded. Worth a manual walk-through of that page.`,
      detail: [
        { name: 'Page', value: f.path },
        ...(f.sampleText ? [{ name: 'Clicked element (sample)', value: f.sampleText }] : []),
        { name: STUCK.rageclick, value: f.n },
      ],
    });
  }
  if (items.length === 0) {
    items.push({ id: 'friction:clean', stableKey: 'friction:clean', severity: 'win', text: 'No stuck spots above noise level in this range.' });
  }
  return items;
}

export function actionsFor(variant, data) {
  if (!data) return [];
  if (variant === 'analytics') return [...acquisitionActions(data), ...behaviorActions(data)];
  if (variant === 'friction') return frictionActions(data);
  if (variant === 'health') return healthItems(data); // the same items Site health's panel renders (Q17)
  return [];
}
