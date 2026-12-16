// The redesigned Install page's decisions (app audit 2026-09-30,
// 01-first-day/install) — pure, no fetch, no JSX, pinned by
// apps/web/tests/install-page.test.ts.
//
// ONE VERDICT, AND IT COMES FROM ARRIVALS. "Is it sending?" is read off
// /install-verify (the day's count and the last event), the same reading the
// Home note, the digest and the MCP tool give. The check somebody presses is a
// footnote under it and never changes the chip: the check proves the line is on
// the homepage with this key and that we accept the key, not that anything
// arrived. Its test is dropped on purpose, so zero stored rows is success.
//
// RED MEANS BROKEN. A workspace that has not added the line yet has broken
// nothing, so "never arrived" is grey here; it is red only when the homepage
// already carries this site's key and still nothing has ever arrived.
//
// No all-time count: the route stopped counting the whole history on
// 2026-10-04, and the page says only what the last day and the last event prove.

import {
  INSTALL_NEVER,
  INSTALL_NEVER_DETAIL,
  INSTALL_KEY_UNREAD,
  INSTALL_WRONG_KEY,
  INSTALL_WRONG_KEY_DETAIL,
  installLine,
  ownVisitQuiet,
  ownVisitsSeen,
} from '../../../../../packages/db/src/install-copy';
import { fmtDate } from './boardView';
import { INSTALL_FAULT_COPY, faultCopy } from './install-logic';
import { installVerdict, tagState } from './install-verify';
import { wrongKey } from './wizard-logic';

/* ------------------------------------------------------------------------- *
 * Numbers and times
 * ------------------------------------------------------------------------- */

const EN = 'en-US';
const isNum = (n) => n !== null && n !== undefined && n !== '' && Number.isFinite(Number(n));

/* [removed when published: a note that named a real site or a private business detail] */
export function fmtFull(n) {
  return isNum(n) ? Number(n).toLocaleString(EN, { maximumFractionDigits: 2 }) : '—';
}

/* [removed when published: a note that named a real site or a private business detail] */
export function fmtCompact(n) {
  if (!isNum(n)) return '—';
  const x = Number(n);
  const a = Math.abs(x);
  const sign = x < 0 ? '-' : '';
  const r1 = (v) => Math.round(v * 10) / 10;
  if (r1(a) < 1000) return sign + fmtFull(r1(a));
  for (const [unit, div] of [['K', 1e3], ['M', 1e6], ['B', 1e9]]) {
    const v = r1(a / div);
    if (v < 1000 || unit === 'B') return `${sign}${v.toLocaleString(EN, { maximumFractionDigits: 1 })}${unit}`;
  }
  return '—';
}

/** Postgres "2026-09-30 16:07:48.379+00" and ISO both, as a Date; null otherwise. */
export function parseTs(at) {
  if (at === null || at === undefined || at === '') return null;
  const iso = String(at).trim().replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Local date and time ("Sep 30, 08:07 PM"), never the raw stamp. */
export const localDate = (at) => fmtDate(parseTs(at) ?? null);

/** "52 min ago", against the one clock the page passes in. */
export function agoText(at, now) {
  const d = parseTs(at);
  if (!d) return null;
  const min = (now - d.getTime()) / 60000;
  if (min < 1) return 'less than a minute ago';
  if (min < 60) return `${Math.round(min)} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/* ------------------------------------------------------------------------- *
 * The verdict
 * ------------------------------------------------------------------------- */

const tagHere = (read) => {
  const t = read?.report?.tag;
  return t?.state === 'present' && t.matchesWorkspace === true;
};

/**
 * loading · unread · sending · silent · never · own_visits_only · broken · bot_filtered_only · wrong_key. Only
 * /install-verify and the homepage read decide it; a check somebody pressed never does.
 * CVL-500: nothing from a visitor but the owner's own visits on the site in the last day is a working tag —
 * never "Not added yet"; an older own visit is quiet ('silent'), as a visitor's would be.
 */
export function pageVerdict({ verify, verifyError, detect }) {
  const v = installVerdict(verify);
  if (!v) return verifyError ? 'unread' : 'loading';
  if (v.state === 'never') {
    const t = tagState(verify);
    if (t === 'own_visits_only' || t === 'silent') return t;
  }
  if (v.state === 'never' && tagHere(detect)) return 'broken';
  // CVL-500 A: nothing arrived and the homepage's tag has another site's key — not "Not added yet": replace it.
  if (v.state === 'never' && wrongKey(detect)) return 'wrong_key';
  return v.state;
}

export const STATUS_CHIP = {
  sending: { severity: 'win', label: 'Sending' },
  silent: { severity: 'warn', label: 'Quiet for a day' },
  never: { severity: 'info', label: 'Not added yet' },
  own_visits_only: { severity: 'info', label: 'Only your own visits so far' },
  bot_filtered_only: { severity: 'info', label: 'Only bots so far' },
  broken: { severity: 'broken', label: 'Broken' },
  wrong_key: { severity: 'broken', label: 'Another site’s key' },
  loading: { severity: 'info', label: 'Loading…' },
  unread: { severity: 'info', label: 'Not read yet' },
};

/** The status sentence: the shared one, word for word; none while loading. */
export function statusLine(verdict, verify) {
  if (verdict === 'loading') return null;
  if (verdict === 'unread') {
    return 'We could not read what has arrived just now, so we cannot say whether it is sending. We look again every minute.';
  }
  if (verdict === 'broken') return installLine(INSTALL_NEVER, INSTALL_NEVER_DETAIL);
  if (verdict === 'wrong_key') return installLine(INSTALL_WRONG_KEY, INSTALL_WRONG_KEY_DETAIL);
  if (verdict === 'own_visits_only') return ownVisitsLine(verify);
  if (verdict === 'silent' && verify?.last_event_at == null) return ownVisitQuietLine(verify);
  return installVerdict(verify)?.line ?? null;
}

/** CVL-500: what a check found when only the owner's own visits arrived — when (local time), and how many. */
export const ownVisitsLine = (verify) =>
  ownVisitsSeen(localDate(verify?.own_last_event_at), Number(verify?.own_events_24h) || 0);

/** CVL-500 review: the owner's own visit was the last thing seen, more than a day ago — dated. */
export const ownVisitQuietLine = (verify) => ownVisitQuiet(localDate(verify?.own_last_event_at));

/** The header caption follows the state; the setup link only while nothing has arrived. */
export function headerCaption(verdict) {
  if (verdict === 'sending') {
    return { text: 'Your site is sending. The line stays here in case a redeploy or a theme change removes it.', setupLink: false };
  }
  if (verdict === 'silent' || verdict === 'bot_filtered_only' || verdict === 'own_visits_only') return { text: null, setupLink: false };
  return { text: 'One line of code on your site is what makes every other page here real.', setupLink: true };
}

/** Nothing has ever arrived: the line is the job, so it comes first. */
export const lineFirst = (verdict) => verdict === 'never' || verdict === 'broken' || verdict === 'wrong_key';

/** Copy is the page's main button until the site is sending. */
export const lineEmphasis = (verdict) => (verdict === 'sending' ? 'outlined' : 'contained');

export const LINE_HOW = 'Paste it into the part of your site that every page shares — usually called the head — then publish.';
export const LINE_STEPS = [
  'Copy the line',
  'Paste it into the part every page shares (the head), then publish',
  'Open your site once — “Events are arriving” below ticks itself when the first ones land.',
];

/* ------------------------------------------------------------------------- *
 * The checklist
 * ------------------------------------------------------------------------- */

export const MEASURED_NOTE = 'Measured from the events that reached us, not from the code on the page.';
const hasAddress = (url) => typeof url === 'string' && url.trim() !== '';

/**
 * Row 1. A workspace made from a name only has no address: a step, not a
 * fault. Both reads carry the address; whichever answers first fills the row.
 */
export function addressRow(tag, detect) {
  const read = tag ?? detect;
  if (!read) return { icon: 'pending' };
  if (!hasAddress(read.site_url) || detect?.fault === 'no_site_url') {
    return { icon: 'todo', value: 'Not set yet', action: 'Add it in Settings', note: INSTALL_FAULT_COPY.no_site_url.recommendation };
  }
  return { icon: 'ok', url: read.site_url, action: 'Change in Settings' };
}

/**
 * Row 2, from the newest homepage read: the check's own once one has come back,
 * else detect's. Only a site_* fault is about the read; a collector_* fault is
 * the check's footnote.
 */
export function homepageRow({ detect, detectDone, check }) {
  const read = check ?? detect;
  if (!read && !detectDone) return { icon: 'pending' };
  if (!read || read.fault === 'no_site_url') return { icon: 'todo', value: 'Not read yet' };
  if (/^site_/.test(read.fault ?? '')) {
    const copy = faultCopy(read.fault);
    return { icon: copy.severity === 'broken' ? 'bad' : 'warn', value: copy.message, ink: copy.severity };
  }
  const when = `Read ${localDate(read.checked_at)} · we read the homepage only`;
  const t = read.report?.tag;
  if (tagHere(read)) return { icon: 'ok', value: when };
  if (wrongKey(read)) {
    const copy = INSTALL_FAULT_COPY.tag_wrong_key;
    return { icon: 'bad', value: copy.message, ink: 'broken', note: copy.recommendation };
  }
  // CVL-500 A review: a tag address with no key we could read is not another site's (wizard-logic wrongKey).
  if (t?.state === 'present') return { icon: 'warn', value: `${INSTALL_KEY_UNREAD} · ${when}` };
  const row = { icon: 'todo', value: `Not on your homepage yet · ${when}` };
  return check ? { ...row, note: INSTALL_FAULT_COPY.tag_absent.recommendation } : row;
}

/** Row 3, measured from the events that reached us. Compact in the row, full on hover. */
export function arrivalsRow(verdict, verify, now) {
  if (verdict === 'loading') return { icon: 'pending' };
  if (verdict === 'unread') return { icon: 'todo', text: 'Not read yet' };
  if (verdict === 'sending') {
    return {
      icon: 'ok',
      parts: [
        { text: `${fmtCompact(verify.events_24h)} in the last 24 hours`, title: fmtFull(verify.events_24h) },
        { text: `last one ${agoText(verify.last_event_at, now)}`, title: localDate(verify.last_event_at) },
      ],
      note: MEASURED_NOTE,
    };
  }
  if (verdict === 'silent') {
    return {
      icon: 'warn',
      parts: [{ text: 'None in the last 24 hours' }, { text: `last one ${localDate(verify.last_event_at ?? verify.own_last_event_at)}` }],
      note: INSTALL_FAULT_COPY.silent_for_a_day.recommendation,
    };
  }
  if (verdict === 'own_visits_only') {
    return {
      icon: 'ok',
      parts: [{ text: 'Only your own visits so far, not counted' }, { text: `last one ${localDate(verify.own_last_event_at)}` }],
      note: MEASURED_NOTE,
    };
  }
  if (verdict === 'bot_filtered_only') return { icon: 'todo', text: 'Only bots so far. We look again every minute.', note: MEASURED_NOTE };
  return { icon: verdict === 'broken' || verdict === 'wrong_key' ? 'bad' : 'todo', text: 'None so far. We look again every minute.', note: MEASURED_NOTE };
}

/* ------------------------------------------------------------------------- *
 * The check — a footnote to the verdict
 * ------------------------------------------------------------------------- */

export const CHECK_CAPTION = 'Reads your homepage and sends one test to us. The test is never counted as a visit.';
export const NO_ADDRESS_CAPTION = 'Add your site’s address first. Until then there is no homepage for us to read.';
// The Setup wizard's sentence (SetupWizard.jsx), word for word.
export const CHECK_REFUSED =
  'The check did not run. Only the owner, or someone the owner gave the Data connections right, can run it.';

export function checkButton({ loading, noAddress, busy, readOnce }) {
  if (noAddress) return { label: 'Check now', disabled: true };
  if (busy) return { label: 'Checking…', disabled: true };
  return { label: readOnce ? 'Check again' : 'Check now', disabled: Boolean(loading) };
}

/**
 * What a pressed check proved, in one line — or its fault, or its refusal.
 * `failed` is an answer that was neither (a 5xx): it gets faultCopy's own
 * sentence for a code we cannot read, never silence — in amber, because it is
 * our answer that failed, not the owner's site.
 */
export function checkOutcome(check, refused, failed = false) {
  if (refused) return { kind: 'refused', text: CHECK_REFUSED, severity: 'warn' };
  if (failed) {
    const copy = faultCopy(null);
    return { kind: 'fault', text: copy.message, recommendation: copy.recommendation, severity: 'warn' };
  }
  if (!check) return null;
  if (check.fault) {
    const copy = faultCopy(check.fault);
    return { kind: 'fault', text: copy.message, recommendation: copy.recommendation, severity: copy.severity };
  }
  const when = localDate(check.checked_at);
  if (check.probe?.accepted && tagHere(check)) {
    return { kind: 'clean', text: `Checked ${when} — the line on your homepage carries this site’s key, and we accept that key.` };
  }
  return { kind: 'plain', text: `Checked ${when}.` };
}

/* ------------------------------------------------------------------------- *
 * Refusals, re-reads, copying
 * ------------------------------------------------------------------------- */

const REFUSED_TITLE = 'We can’t show this site’s install';

/** The tag read's refusal as its own card; null while loading, on success, or service down. */
export function refusal(status, wsName) {
  if (status === null || status === undefined || status === 0 || status === 200) return null;
  if (status === 403) {
    return {
      title: REFUSED_TITLE,
      body: `Your account is not a member of ${wsName}, so its line and status are not shown to you. Ask the workspace owner to add you.`,
      signIn: false,
    };
  }
  if (status === 401) return { title: REFUSED_TITLE, body: 'You are signed out. Sign in again to see this site’s line.', signIn: true };
  return { title: REFUSED_TITLE, body: 'We could not read this site’s line just now. Nothing you did caused it — try again in a moment.', retry: true };
}

/** C10: every 10 s while nothing is arriving — the route keeps a "nothing yet"
 *  for only 5 s (server.mjs), so the first event shows up within one look. */
export const REREAD_MS = 10_000;

/** Re-read while nothing is arriving and somebody can see the page. */
export const shouldReread = (state, visibility) => state !== 'sending' && visibility !== 'hidden';

/** Writes `text` unchanged; true only when the write landed. */
export async function copyExact(text, clipboard) {
  if (!text || typeof clipboard?.writeText !== 'function') return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const copyLabel = ({ copied, wide }) => (copied ? 'Copied' : wide ? 'Copy the line' : 'Copy');
