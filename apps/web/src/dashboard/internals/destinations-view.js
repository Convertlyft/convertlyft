// The redesigned Destinations page's decisions and sentences (app audit 2026-09-30,
// 06-follow-up/destinations) — pure, no fetch, no JSX, so they are vitest-seamed
// (apps/web/tests/destinations-view.test.ts) and the components stay mechanical.
//
// EVERY NUMBER IS THE SERVER'S. Counts come from each place's `week` (7 days,
// destination-week.ts), the limits from `rules`, and the log from `sent`
// (destination-log.ts). This file only words them, and a count with no window or a
// figure the server did not send is never written here.
//
// THE COLOUR IS THE MEANING (voice.md): green delivered, amber held back by the daily
// limit (the owner is missing messages), red failing or not delivered, grey the rest
// — switched off, waiting, a test, not sent for a reason the owner chose.

const MUTED = 'muted';

/** One status per place. Off wins over everything: switched off is a choice. */
export const STATUS = {
  failing: { label: 'Failing', sev: 'broken' },
  limit: { label: 'Daily limit hit', sev: 'warn' },
  working: { label: 'Working', sev: 'win' },
  waiting: { label: 'Waiting', sev: 'info' },
  off: { label: 'Off', sev: 'info', outlined: true },
};

export function placeStatus(row) {
  if (!row?.enabled) return 'off';
  const w = row.week;
  if (w?.latest?.outcome === 'failed') return 'failing';
  // The limit's own window (a rolling 24 hours), so a hold last Tuesday is not "hit" now.
  if ((w?.held_back_24h ?? 0) > 0) return 'limit';
  if (w?.latest?.outcome === 'delivered') return 'working';
  return 'waiting';
}

const NUMBER = new Intl.NumberFormat('en-US');
/** In full, never compact: none of these is a headline card. */
export const fmtCount = (n) => NUMBER.format(n ?? 0);
const plural = (n, one, many) => (n === 1 ? one : many);

/* ------------------------------------------------------------------------- *
 * time, in the viewer's zone (en-US, 12-hour)
 * ------------------------------------------------------------------------- */

const fmt = (options, timeZone) => new Intl.DateTimeFormat('en-US', { ...options, ...(timeZone ? { timeZone } : {}) });
export const fmtDay = (iso, timeZone) => fmt({ month: 'short', day: 'numeric' }, timeZone).format(new Date(iso));
export const fmtClock = (iso, timeZone) => fmt({ hour: 'numeric', minute: '2-digit', hour12: true }, timeZone).format(new Date(iso));
export const fmtWhen = (iso, timeZone) => `${fmtDay(iso, timeZone)}, ${fmtClock(iso, timeZone)}`;
/** Date, time and zone, for hover. */
export const fmtFull = (iso, timeZone) =>
  fmt({ dateStyle: 'medium', timeStyle: 'long' }, timeZone).format(new Date(iso));

/* ------------------------------------------------------------------------- *
 * a place's last seven days
 * ------------------------------------------------------------------------- */

export function weekCounts(row) {
  const w = row?.week;
  const out = [];
  if (w?.delivered) out.push({ tone: 'win', icon: 'check', text: `${fmtCount(w.delivered)} delivered` });
  if (w?.held_back) out.push({ tone: 'warn', icon: 'pause', text: `${fmtCount(w.held_back)} held back` });
  if (w?.not_delivered) out.push({ tone: 'broken', icon: 'cross', text: `${fmtCount(w.not_delivered)} not delivered` });
  if (w?.not_sent) out.push({ tone: MUTED, icon: null, text: `${fmtCount(w.not_sent)} not sent` });
  return out.length ? out : [{ tone: MUTED, icon: null, text: 'None yet' }];
}

/** The line under the counts: why it is off, since when it fails, or the last delivery. */
export function weekCaption(row, timeZone) {
  if (!row?.enabled) return 'Switched off. Nothing goes here until you switch it back on.';
  const w = row.week;
  if (placeStatus(row) === 'failing' && w?.failing_since) {
    // No-break spaces keep "(78 in all)" from breaking inside its brackets.
    return `Every message since ${fmtDay(w.failing_since, timeZone)} has failed (${fmtCount(w.failing_count)} in all)`;
  }
  if (w?.last_delivered_at) return `Last delivered ${fmtWhen(w.last_delivered_at, timeZone)}`;
  return null;
}

/* ------------------------------------------------------------------------- *
 * the header
 * ------------------------------------------------------------------------- */

/**
 * The status sentence, worst place first: a place getting nothing, then each place
 * the daily limit held messages back from. Each clause carries its tone.
 */
export function statusClauses(places, wsName, rules, lastTest, timeZone) {
  const ws = wsName || 'this site';
  if (!places?.length) {
    return [{ tone: null, text: `Nothing is set up yet. Add a place below and we will send what we find on ${ws} there as we find it, as well as keeping it here.` }];
  }
  const total = places.length;
  const out = [];
  const failing = places.filter((p) => placeStatus(p) === 'failing');
  if (failing.length) {
    const f = failing[0];
    const since = f.week?.failing_since ? ` since ${fmtDay(f.week.failing_since, timeZone)}` : '';
    out.push({
      tone: 'broken',
      text: `${fmtCount(failing.length)} of ${fmtCount(total)} ${plural(total, 'place', 'places')} ${plural(failing.length, 'is', 'are')} not getting anything: every message to ${f.label}${since} has failed.`,
    });
  }
  const days = rules?.window_days;
  const ceiling = rules?.daily_ceiling;
  if (typeof days === 'number' && typeof ceiling === 'number') {
    for (const p of places.filter((x) => placeStatus(x) === 'limit')) {
      out.push({
        tone: 'warn',
        text: `${p.label} got ${fmtCount(p.week.delivered)} in the last ${days} days, and ${fmtCount(p.week.held_back)} more were held back by the ${ceiling}-a-day limit.`,
      });
    }
  }
  if (out.length) return out;
  const on = places.filter((p) => p.enabled);
  if (!on.length) {
    return [{ tone: null, text: `${fmtCount(total)} ${plural(total, 'place is', 'places are')} set up, and ${plural(total, 'it is', 'all are')} switched off. Nothing is being sent.` }];
  }
  let text = `${fmtCount(on.length)} ${plural(on.length, 'place gets', 'places get')} to-dos from ${ws}.`;
  if (lastTest?.outcome === 'delivered' && on.every((p) => !p.week?.latest)) {
    text += ' The test was delivered; nothing new has met its setting since you added it.';
  }
  return [{ tone: null, text }];
}

export function headerCaption(rules) {
  if (!rules?.sources || typeof rules.daily_ceiling !== 'number') return null;
  return `What can send a message: ${rules.sources}. At most ${rules.daily_ceiling} messages go to any one place in any 24 hours; the rest stay here.`;
}

/** Said under the two settings it limits. */
export function limitLine(rules) {
  if (typeof rules?.daily_ceiling !== 'number') return null;
  return `At most ${rules.daily_ceiling} go here in any 24 hours. Past that we do not send the rest here, and they are not sent later. Every one stays in Convertlyft.`;
}

const NEXT_STEP = {
  webhook: 'Check the address with whoever set it up, then send a test.',
  email: 'Check the address is right, then send a test.',
  telegram: 'Check the chat is still linked in Settings, then send a test.',
  slack: 'Check Convertlyft is still in the channel, then send a test.',
};

/** Under a failing place: the retry limit from the server, then what to do. */
export function retryLine(rules, kind) {
  if (typeof rules?.retry_attempts !== 'number') return null;
  return `We try each message up to ${rules.retry_attempts} times, a few minutes apart, then stop. ${NEXT_STEP[kind] ?? NEXT_STEP.webhook}`;
}

/* ------------------------------------------------------------------------- *
 * answers in the row
 * ------------------------------------------------------------------------- */

export function testResultLine(test) {
  if (!test) return null;
  if (test.phase === 'sending') return { tone: MUTED, text: 'Sending a test…' };
  if (test.outcome === 'delivered') return { tone: MUTED, text: 'Test delivered just now' };
  return { tone: 'broken', text: `Test not delivered: ${test.reason ?? 'we did not get an answer.'}` };
}

export function savedNote(label, thresholdLabel) {
  const what = String(thresholdLabel ?? '');
  return `Saved. ${label} now gets ${what.charAt(0).toLowerCase()}${what.slice(1)}.`;
}

export function removeLines(row, wsName) {
  const ws = wsName || 'this site';
  const n = row?.week?.delivered ?? 0;
  return [
    `Nothing more from ${ws} goes to ${row.label}.`,
    n > 0
      ? `Its record of what was sent is deleted with it, including the ${fmtCount(n)} delivered in the last ${row.week.days} days.`
      : 'Its record of what was sent is deleted with it.',
    'To stop messages for a while and keep the record, switch it off instead.',
  ];
}

/* ------------------------------------------------------------------------- *
 * what was sent
 * ------------------------------------------------------------------------- */

export const RESULT = {
  delivered: { label: 'Delivered', sev: 'win' },
  failed: { label: 'Not delivered', sev: 'broken' },
  held: { label: 'Held back', sev: 'warn' },
  other: { label: 'Not sent', sev: 'info' },
  test: { label: 'Test', outlined: true },
};

export const FILTERS = [
  ['all', 'All'],
  ['delivered', 'Delivered'],
  ['failed', 'Not delivered'],
  ['held', 'Held back'],
  ['test', 'Tests'],
];

export function resultOf(entry) {
  if (entry.reason === 'test') return 'test';
  if (entry.outcome === 'delivered') return 'delivered';
  if (entry.outcome === 'failed') return 'failed';
  return entry.skip_code === 'daily_limit' ? 'held' : 'other';
}

export function filterEntries(entries, filter, place) {
  return (entries ?? []).filter(
    (e) => (filter === 'all' || resultOf(e) === filter) && (place === 'all' || e.destination_id === place),
  );
}

export const TEST_MESSAGE = 'Test message (an example, not your site)';

export function entryMessage(entry) {
  if (entry.reason === 'test') return TEST_MESSAGE;
  if (entry.kind === 'group' && entry.count > 1) return `${fmtCount(entry.count)} messages`;
  return entry.title ?? 'A message whose title is no longer stored';
}

export function entryWhen(entry, timeZone) {
  const a = entry.first_at;
  const b = entry.last_at;
  if (entry.kind !== 'group' || fmtWhen(a, timeZone) === fmtWhen(b, timeZone)) return fmtWhen(b, timeZone);
  if (fmtDay(a, timeZone) === fmtDay(b, timeZone)) return `${fmtWhen(a, timeZone)} – ${fmtClock(b, timeZone)}`;
  return `${fmtWhen(a, timeZone)} – ${fmtWhen(b, timeZone)}`;
}

/** A message links to its own error (or finding), never the plain list. */
export function entryLink(item, ws) {
  if (!item || item.reason === 'test') return null;
  if (item.fingerprint) return { href: `#/errors?ws=${ws}&issue=${encodeURIComponent(item.fingerprint)}`, label: 'Open in Errors' };
  if (item.stable_key) return { href: `#/insights?ws=${ws}&focus=${encodeURIComponent(item.stable_key)}`, label: 'Open in What to do' };
  return null;
}

/** Keep both ends of a long title: the start says what, the end says which. */
export function midCut(s, max) {
  const text = String(s ?? '');
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.62);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

/* ------------------------------------------------------------------------- *
 * when the page cannot be read
 * ------------------------------------------------------------------------- */

export function cannotRead(status, wsName) {
  if (status === 403) {
    return {
      tone: 'info',
      text: `You are not a member of ${wsName || 'this site'}, so you cannot see where its to-dos go.`,
      caption: 'Ask its owner to add you in Settings, Team.',
    };
  }
  if (status === 401) {
    return { tone: 'info', text: 'You are signed out. Sign in again, then come back here.', action: 'sign-in' };
  }
  return {
    tone: 'broken',
    text: 'We could not load this page just now, so we cannot show where to-dos go. Nothing you set up has changed.',
    action: 'retry',
  };
}
