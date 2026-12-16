// Site health's own small rules and sentences: the fix batch (modules 3-4)
// and the redesign (app audit 2026-09-30, 03-fix/health). Pure: no fetch, no
// JSX. Pinned by tests/health-verdict.test.ts and tests/health-page-model.test.ts.
import { SOURCES } from '../../../../../packages/db/src/owner-words';
import { channelName, freshness } from './analyticsModel';
import { dayLabel } from './homeFormat';
import {
  MIN_LOADS,
  RATE_WORD,
  VITAL_KEYS,
  VITAL_LIMITS,
  VITAL_NAMES,
  VITAL_NOUNS,
  compactCount,
  fullCount,
  limitText,
  mostOften,
  nOf,
  rateVital,
  shareText,
  startPageIndex,
  vitalText,
  visitsText,
} from './healthReport';
import { zoneWords } from './reportZone';

// The tag stored every iPhone as 'tablet' from the 2026-08-25 change until the
// fix shipped on 2026-10-04 (commit 8df0f105), and the old rows were not
// backfilled — the owner's choice.
const IPHONE_AS_TABLET = { from: '2026-08-25', to: '2026-10-04' };

/** Whether the range reaches into those weeks, so phones and tablets must be counted together. */
const reachesIphoneWeeks = (from, to) => Boolean(from && to && to >= IPHONE_AS_TABLET.from && from <= IPHONE_AS_TABLET.to);

/**
 * NO DATA IS NOT AN ALL-CLEAR — the rule PR #332 set for Live and What to do.
 * A workspace nothing reached got three green all-clears here ("No failed
 * loads", "No exceptions", "0 crashed") and nothing saying the tag was not
 * sending. `everSessions` is the roster's all-time visit count (null while
 * unknown): only it can tell "never arrived" from "a quiet range", and the
 * range wording is the one that is true when it is unknown.
 */
export function healthEmptyLine(data, everSessions) {
  const v = data?.vitals ?? {};
  const arrived =
    (data?.sessions ?? 0) > 0 ||
    ['nLcp', 'nInp', 'nCls', 'nFcp', 'nTtfb'].some((k) => (v[k] ?? 0) > 0) ||
    (data?.resourceErrors ?? []).length > 0 ||
    (data?.exceptions ?? []).length > 0;
  if (arrived) return null;
  if (everSessions === 0) {
    return {
      text: 'Nothing has reached us from this site yet, so there is nothing to measure. This page fills in once visits arrive.',
      action: { label: 'Go to Install', page: 'install' },
    };
  }
  return {
    text: 'Nothing reached us from this site in this range, so there is nothing to measure. If you expected visits, check the install.',
    action: { label: 'Check the install', page: 'install' },
  };
}

const plural = (n, one, many) => (Number(n) === 1 ? one : many);
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const andJoin = (a) => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const JUDGED = new Set(['good', 'mid', 'poor']);
const RANK = { good: 0, mid: 1, poor: 2 };

/** The line under the heading: real dates, the time zone, how it is measured, when it was read. */
/** @param {{ from?: string | null, to?: string | null, at?: string | null, stale?: boolean }} [read] */
export function healthCaption({ from = null, to = null, at = null, stale = false } = {}) {
  return [
    from && to ? `${dayLabel(from)} – ${dayLabel(to)}, ${zoneWords()}` : zoneWords(),
    'measured in the browsers of the people visiting',
    'your own visits are left out',
    ...(at ? [freshness(at, stale)] : []),
  ].join(' · ');
}

/**
 * Nothing measured: one card in What to fix first, no tiles, no green. A site
 * nothing has reached keeps PR #360's words (healthEmptyLine); a site that sent
 * visits but no measured page load is told exactly that.
 */
/** @param {any} data @param {number | null} everSessions @param {{ from?: string | null, to?: string | null }} [range] */
export function healthEmpty(data, everSessions, { from = null, to = null } = {}) {
  if (VITAL_KEYS.some((k) => nOf(data, k) > 0)) return null;
  const lead = 'Nothing measured yet, so nothing to judge.';
  const line = healthEmptyLine(data, everSessions);
  if (line) return { lead, ...line };
  const window = from && to ? ` from ${dayLabel(from)} to ${dayLabel(to)}` : ' in this range';
  return {
    lead,
    text: `We found no measured page loads${window}. We measure speed in the browsers of the people visiting, when a page finishes loading.`,
    action: { label: 'Check the install', page: 'install' },
  };
}

/** Compare mode: say so when the window before could not be read, or had nothing in it. */
/** @param {{ priorLabel?: string | null, priorFailed?: boolean, prior?: any, priorLoaded?: boolean }} [state] */
export function compareNote({ priorLabel = null, priorFailed = false, prior = null, priorLoaded = false } = {}) {
  if (!priorLabel) return null;
  if (priorFailed) return `We couldn’t read ${priorLabel}, so there is nothing to compare.`;
  if (!prior && priorLoaded) return `Nothing was measured on ${priorLabel}, so there is nothing to compare.`;
  return null;
}

const COUNT_NOTE = {
  inp: ' · only loads where someone tapped, clicked or typed',
  cls: ' · Safari and Firefox don’t report this',
};

/** One measure's tile: what it is called, its verdict, how every load rated, its limits, its count. */
/** @param {any} data @param {string} key @param {{ prior?: any, priorLabel?: string | null }} [compare] */
export function vitalTile(data, key, { prior = null, priorLabel = null } = {}) {
  const rate = rateVital(data, key);
  const judged = JUDGED.has(rate);
  const n = nOf(data, key);
  const r = data?.vitalsRatings?.[key] ?? {};
  const ratings = { good: Number(r.good ?? 0), mid: Number(r.mid ?? 0), poor: Number(r.poor ?? 0) };
  const total = ratings.good + ratings.mid + ratings.poor;
  let shares = null;
  let barLabel = null;
  if (total) {
    // Under the floor the split is given in counts: a share of six loads is not a finding.
    const part = judged ? (k) => shareText(ratings[k], total) : (k) => fullCount(ratings[k]);
    shares = `${part('good')} good · ${part('mid')} needs work · ${part('poor')} poor`;
    barLabel = `${VITAL_NAMES[key]}: ${part('good')} good, ${part('mid')} needs work, ${part('poor')} poor`;
  }
  const loads = plural(n, 'page load', 'page loads');
  const oldN = key === 'inp' ? Number(data?.vitals?.nInpOld ?? 0) : 0;
  const until = data?.vitals?.inpOldUntil;
  const oldNote = oldN > 0
    ? `${fullCount(oldN)} ${plural(oldN, 'reading', 'readings')}${until ? ` up to ${dayLabel(until)}` : ''} ${oldN === 1 ? 'was' : 'were'} measured a different way and ${oldN === 1 ? 'is' : 'are'} left out.`
    : null;
  let was = null;
  let change = null;
  if (prior && priorLabel) {
    const r0 = rateVital(prior, key);
    if (r0 === 'none') {
      was = `nothing measured on ${priorLabel}`;
    } else {
      was = `was ${vitalText(key, prior.vitals[key])} on ${priorLabel}${r0 === 'few' ? ' (too few to judge)' : ''}`;
      // Colour only when the verdict word changes; no invented "no-change band".
      if (judged && JUDGED.has(r0) && r0 !== rate) {
        change = RANK[rate] > RANK[r0]
          ? { tone: 'warn', text: `slipped from ${RATE_WORD[r0]} to ${RATE_WORD[rate]}` }
          : { tone: 'win', text: `now ${RATE_WORD[rate]}` };
      }
    }
  }
  return {
    key,
    name: VITAL_NAMES[key],
    code: VITAL_LIMITS[key].label,
    value: vitalText(key, data?.vitals?.[key]),
    rate,
    judged,
    chip: judged ? RATE_WORD[rate] : rate === 'few' ? 'Too few to judge' : 'No readings yet',
    ratings,
    shares,
    barLabel,
    limits: `Good under ${limitText(key, 'good')} · poor over ${limitText(key, 'poor')}`,
    count: `${compactCount(n)} ${loads}${COUNT_NOTE[key] ?? ''}`,
    countFull: `${fullCount(n)} ${loads}`,
    oldNote,
    was,
    change,
  };
}

/**
 * One measure's daily line, or null when it is not drawn (under the floor, or
 * no day has a reading). The scale is capped at the poor line or twice the
 * [removed when published: a note that named a real site or a private business detail]
 * 28 s) does not press the rest of the line and the good limit to the floor;
 * the hover still gives the real value and that day's own count.
 */
/** @param {any} data @param {string} key @param {any} [prior] */
export function sparkSeries(data, key, prior = null) {
  if (!JUDGED.has(rateVital(data, key))) return null;
  const rows = data?.vitalsDaily ?? [];
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const values = rows.map((r) => num(r[key]));
  if (!values.some((v) => v !== null)) return null;
  const pRows = prior?.vitalsDaily ?? null;
  const priorValues = pRows ? pRows.map((r) => num(r[key])) : null;
  const all = [...values, ...(priorValues ?? [])].filter((v) => v !== null).sort((a, b) => a - b);
  const median = all[Math.floor((all.length - 1) / 2)];
  const { good, poor } = VITAL_LIMITS[key];
  const top = Math.min(all[all.length - 1], Math.max(poor, 2 * median));
  const dayOf = (rs) => (i) => (rs[i] ? dayLabel(String(rs[i].d).slice(0, 10)) : '');
  const valueOf = (rs, vs) => (i) => {
    if (vs[i] === null || vs[i] === undefined) return 'no reading';
    const c = rs[i]?.n?.[key];
    return `${vitalText(key, vs[i])}${c !== null && c !== undefined ? ` · ${fullCount(c)} ${plural(c, 'page load', 'page loads')}` : ''}`;
  };
  const tipOf = (rs, vs) => (i) => (rs[i] ? `${dayOf(rs)(i)}: ${valueOf(rs, vs)(i)}` : '');
  return {
    values,
    counts: rows.map((r) => Number(r.n?.[key] ?? 0)),
    prior: priorValues,
    yMax: 1.1 * Math.max(good, top),
    good,
    dayOf: dayOf(rows),
    tip: tipOf(rows, values),
    valueTip: valueOf(rows, values),
    priorTip: pRows ? tipOf(pRows, priorValues) : null,
  };
}

/** "Pages with poor loads": its caption, its rows, or why it cannot rank yet. */
/** @param {any} data */
export function pagesModel(data) {
  const pages = data?.slowPages ?? [];
  const site = data?.vitalsSite ?? null;
  const judged = VITAL_KEYS.some((k) => JUDGED.has(rateVital(data, k)));
  if (!judged) {
    if (!pages.length) return { caption: null, fewText: 'Too few loads to rank pages yet.', rows: [] };
    const which = (site?.pages ?? pages.length) > pages.length
      ? `The ${pages.length} pages with the most poor loads have`
      : `The ${fullCount(pages.length)} ${plural(pages.length, 'page', 'pages')} with a poor load ${pages.length === 1 ? 'has' : 'have'}`;
    return { caption: null, fewText: `Too few loads to rank pages yet. ${which} ${andJoin(pages.map((p) => fullCount(p.n)))} measured loads.`, rows: [] };
  }
  if (!pages.length) return { caption: 'No page had a poor load in this range.', fewText: null, rows: [] };
  const total = Number(site?.pages ?? pages.length);
  const showing = pages.length < total
    ? `Showing the top ${pages.length} of ${fullCount(total)}.`
    : `Showing all ${pages.length}.`;
  const head = site
    ? `${fullCount(site.poor)} of ${fullCount(site.n)} measured loads (${shareText(site.poor, site.n)}) were poor, on ${fullCount(total)} ${plural(total, 'page', 'pages')}. `
    : '';
  const start = startPageIndex(data);
  return {
    caption: `${head}A load is poor when any measure crossed Google’s poor line. Ranked by how many loads were poor, so the page that held up the most visits comes first. ${showing}`,
    fewText: null,
    rows: pages.map((p, i) => {
      const { keys, over } = mostOften(p.overLine);
      const names = andJoin(keys.map((k) => VITAL_NOUNS[k]));
      const count = keys.length ? ` · ${fullCount(over[keys[0]])} ${plural(over[keys[0]], 'load', 'loads')}${keys.length > 1 ? ' each' : ''}` : '';
      return {
        path: p.path,
        n: fullCount(p.n),
        poor: fullCount(p.poor),
        share: shareText(p.poor, p.n),
        few: Number(p.n) < MIN_LOADS,
        start: i === start,
        most: keys.length ? `${cap1(names)}${count}` : '—',
        mostLower: keys.length ? `${names}${count}` : '—',
      };
    }),
  };
}

let REGIONS = null;
try {
  REGIONS = new Intl.DisplayNames(['en-US'], { type: 'region' });
} catch {
  REGIONS = null;
}
/** A country code spelled out, in en-US. @param {string | null | undefined} code */
export function countryName(code) {
  if (!code || code === 'unknown') return 'country unknown';
  try {
    return REGIONS?.of(code) ?? code;
  } catch {
    return code;
  }
}

const deviceWord = (device, merged) => {
  if (device === 'mobile' || device === 'tablet') return merged ? 'phone or tablet' : device === 'mobile' ? 'phone' : 'tablet';
  return device === 'desktop' ? 'desktop' : 'device unknown';
};

function recentLine(l, merged) {
  const place = [l.city, l.country ? countryName(l.country) : null].filter(Boolean).join(', ') || 'place unknown';
  const over = ['lcp', 'fcp', 'ttfb', 'inp', 'cls']
    .filter((k) => l[k] !== null && l[k] !== undefined && Number(l[k]) > VITAL_LIMITS[k].poor)
    .map((k) => `${VITAL_NOUNS[k]} ${vitalText(k, l[k])}`)
    .join(', ');
  const tail = [];
  if (Number(l.longTaskMs) > 0) tail.push(`the page’s code kept it busy for ${vitalText('inp', l.longTaskMs)}`);
  if (l.slowestResourceMs !== null && l.slowestResourceMs !== undefined) tail.push(`slowest file took ${vitalText('lcp', l.slowestResourceMs)}`);
  if (l.resourceCount !== null && l.resourceCount !== undefined) tail.push(`${fullCount(l.resourceCount)} ${plural(l.resourceCount, 'file', 'files')} loaded`);
  const what = [over, ...tail].filter(Boolean).join(' · ');
  return `${dayLabel(l.d)} · ${deviceWord(l.device, merged)} · ${place}${what ? ` — ${what}` : ''}`;
}

/**
 * One page, opened: what crossed the line, who hit it, and its most recent
 * poor loads — every count over ALL of that page's poor loads in the range
 * (ANALYTICS_SQL slowPages, PR #360). Phones and tablets are counted together
 * while the range reaches into the weeks iPhones were stored as tablets
 * (reachesIphoneWeeks); a range wholly after the fix splits them again.
 */
/** @param {any} page @param {{ from?: string | null, to?: string | null }} [range] */
export function pageDrill(page, { from = null, to = null } = {}) {
  const merged = reachesIphoneWeeks(from, to);
  const { over } = mostOften(page.overLine);
  const crossedKeys = VITAL_KEYS.filter((k) => over[k] > 0).sort((a, b) => over[b] - over[a]);
  const sumOver = crossedKeys.reduce((a, k) => a + over[k], 0);
  const dev = page.devices ?? {};
  const known = ['mobile', 'tablet', 'desktop'];
  const groups = merged
    ? [['phone or tablet', Number(dev.mobile ?? 0) + Number(dev.tablet ?? 0)], ['desktop', Number(dev.desktop ?? 0)]]
    : [['phone', Number(dev.mobile ?? 0)], ['tablet', Number(dev.tablet ?? 0)], ['desktop', Number(dev.desktop ?? 0)]];
  groups.push(['device unknown', Object.entries(dev).filter(([k]) => !known.includes(k)).reduce((a, [, c]) => a + Number(c), 0)]);
  const devices = groups.filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1])
    .map(([label, c], i) => `${i ? label : cap1(label)} ${fullCount(c)}`).join(' · ');
  const cs = Object.entries(page.countries ?? {}).map(([k, c]) => [k, Number(c)])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = cs.slice(0, 3);
  const rest = Number(page.poor) - top.reduce((a, [, c]) => a + c, 0);
  const countries = [...top.map(([k, c]) => `${countryName(k)} ${fullCount(c)}`), ...(rest > 0 ? [`elsewhere ${fullCount(rest)}`] : [])].join(' · ');
  // CVL-642: by channel, in Traffic's words; the server files a carried visit's load under direct (CVL-485). The two
  // AI codes are one row, as on Traffic; a code we do not know reads as "We couldn't tell", never the raw key.
  const byChannel = new Map();
  for (const [code, c] of Object.entries(page.channels ?? {})) {
    const named = channelName(code);
    const label = named === code ? SOURCES.unknown.label : named;
    byChannel.set(label, (byChannel.get(label) ?? 0) + Number(c));
  }
  const channels = [...byChannel].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, c]) => `${label} ${fullCount(c)}`).join(' · ');
  return {
    crossed: crossedKeys.map((k) => `${cap1(VITAL_NOUNS[k])} over ${limitText(k, 'poor')} · ${fullCount(over[k])}`),
    crossedNote: sumOver > Number(page.poor)
      ? `One load can cross more than one line, so these add up to more than ${fullCount(page.poor)}.`
      : null,
    visits: page.visits !== null && page.visits !== undefined ? visitsText(page.visits, Boolean(page.visitsEstimated)) : null,
    devices,
    countries,
    channels,
    note: 'Device, country and channel counts are poor loads.',
    recent: (page.recent ?? []).map((l) => ({ sessionId: l.sessionId ?? null, text: recentLine(l, merged) })),
  };
}
