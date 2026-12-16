// ONE VISIT, OPENED IN PLACE ON LIVE (redesign, audit 2026-09-30).
//
// Clicking a visit used to leave Live for Sessions, losing the owner's place in
// a list that was still moving. The open row now reads /session — which already
// returns the channel, the ad click and the link tag — and says where the visit
// came from and what it did, in the Sessions drawer's own words (SessionsGrid
// EVENT_META), with the brief's two changes: "JS error" reads "Page error",
// "Load failure" reads "Something failed to load", and Vitals is not shown.

import { clickIdLabel } from './pathInsights';
import { duration } from './liveFormat';
import { STUCK } from '../../../../../packages/db/src/owner-words';

export const CHANNEL = {
  paid: 'Paid',
  direct: 'Direct',
  organic_search: 'Search',
  ai_referral: 'AI assistant',
  llm_referral: 'AI assistant',
  campaign: 'Campaign link',
  social: 'Social',
  email: 'Email',
  referral: 'Another site',
};

// utm_source codes people tag links with, in the words an owner uses.
const UTM = {
  ig: 'Instagram', instagram: 'Instagram', fb: 'Facebook', facebook: 'Facebook', meta: 'Meta', google: 'Google',
  adwords: 'Google', bing: 'Bing', microsoft: 'Microsoft', tiktok: 'TikTok', tt: 'TikTok', yt: 'YouTube',
  youtube: 'YouTube', li: 'LinkedIn', linkedin: 'LinkedIn', x: 'X', twitter: 'X', snapchat: 'Snapchat',
  pinterest: 'Pinterest', wa: 'WhatsApp', whatsapp: 'WhatsApp', email: 'Email', newsletter: 'Newsletter',
};
const utmName = (s) => (s ? UTM[String(s).toLowerCase()] ?? null : null);

const CONTACT = { whatsapp: 'WhatsApp', tel: 'Phone', phone: 'Phone', email: 'Email', mailto: 'Email' };

/** The chips under "Where they came from". */
export function visitSources(session) {
  const out = [];
  if (session?.channel) out.push(CHANNEL[session.channel] ?? session.channel.replace(/_/g, ' '));
  const paid = clickIdLabel(session?.clickIdKind);
  if (paid) out.push(paid);
  if (session?.utmSource) {
    const name = utmName(session.utmSource);
    out.push(name ? `Tagged: ${name}` : `Tagged “${session.utmSource}”`);
  }
  return out;
}

const host = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

/** [label, severity] for one step. */
const STEP = {
  pageview: (e) => [`Viewed ${e.path ?? ''}`.trim(), ''],
  pageleave: (e) => [`Left ${e.path ?? 'the page'}`, ''],
  scroll: (e) => [e.detail ? `Scrolled ${e.detail}%` : 'Scrolled', ''],
  autocapture: (e) => [e.detail ? `Click: ${e.detail}` : 'Click', ''],
  contact_click: (e) => [e.detail ? `Contact click: ${CONTACT[e.detail] ?? e.detail}` : 'Contact click', 'win'],
  outbound_click: () => ['Outbound', ''],
  dead_click: () => [STUCK.dead_click, 'warn'],
  rageclick: () => [STUCK.rageclick, 'warn'],
  dead_swipe: () => [STUCK.dead_swipe, 'warn'],
  exception: (e) => [`Page error${e.path ? ` on ${e.path}` : ''}`, 'broken'],
  resource_error: () => ['Something failed to load', 'broken'],
};

const secOf = (t) => {
  const [h, m, s] = String(t ?? '').split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

/** At most this many steps in the open row: the newest. The rest are in the full visit. */
export const STEPS_SHOWN = 10;

/**
 * The open row's steps from a /session payload: oldest first, Vitals hidden,
 * and a "Left <page>" dropped when the visit carried on on that same page
 * before its next view (it came back), so only the last leave of a run shows.
 * The first step carries its clock time, every other one "+" the time since it.
 *
 * @param {{ events?: Array<{ t: string, key: string, path?: string|null, detail?: string|null }>, session?: object }} payload
 * @param {{ asideKey?: string | null, asideLabel?: string }} [opts] an error kind the Errors room set aside
 */
export function visitSteps(payload, { asideKey = null, asideLabel = '' } = {}) {
  const evs = (payload?.events ?? []).filter((e) => e.key !== 'web_vitals');
  const kept = evs.filter((e, j) => {
    if (e.key !== 'pageleave' || !e.path) return true;
    for (let n = j + 1; n < evs.length && evs[n].key !== 'pageview'; n += 1) if (evs[n].path === e.path) return false;
    return true;
  });
  if (!kept.length) return { steps: [], earlier: 0 };
  const t0 = secOf(kept[0].t);
  const steps = kept.map((e, i) => {
    let d = secOf(e.t) - t0;
    if (d < 0) d += 86_400; // past the site's midnight
    let [label, sev] = (STEP[e.key] ?? ((x) => [x.key.replace(/_/g, ' '), '']))(e);
    if (asideKey && e.key === asideKey) [label, sev] = [asideLabel, 'aside'];
    const from = e.key === 'resource_error' && host(e.detail) ? `from ${host(e.detail)}` : null;
    return { label, sev, from, time: i === 0 ? e.t : `+${duration(d * 1000)}` };
  });
  const shown = steps.slice(-STEPS_SHOWN);
  return { steps: shown, earlier: steps.length - shown.length };
}

/** "A page error happened on /": the page the error hit, or the page open when it failed. */
export function errorLine(payload, key) {
  const evs = payload?.events ?? [];
  const k = evs.findIndex((e) => e.key === key);
  const what = key === 'exception' ? 'A page error happened' : 'Something failed to load';
  if (k < 0) return what;
  const page = evs[k].path ?? [...evs.slice(0, k)].reverse().find((e) => e.key === 'pageview' && e.path)?.path;
  return page ? `${what} on ${page}` : what;
}

// The classifier's reason codes in the Errors room's own words (errorsDetailCopy.js REASON_WORDS).
const REASON = {
  extension: 'It came from a browser extension.',
  in_app_browser: 'It happened inside an app’s built-in browser.',
  benign: 'Browsers raise this message on their own; it is not a fault in a site’s code.',
  old_browser: 'It happened only in a browser too old for the site.',
  network_abort: 'It never got an answer: the visitor left, or lost signal.',
  ours: 'It came from Convertlyft’s own tag.',
};

const NOTE = {
  in_app_browser: 'Error from an app’s built-in browser — not your site',
  network_abort: 'The visitor left or lost signal — not your site',
  extension: 'Error from a browser extension — not your site',
  old_browser: 'Error from a very old browser — not your site',
  ours: 'Error from Convertlyft’s own tag — not your site',
  benign: 'A browser notice, not a fault — not your site',
};

/** The grey note a set-aside error gets on its row, in place of a red chip. */
export const asideNote = (why) => NOTE[why] ?? 'Not a problem in Errors — nothing to fix';

/**
 * The open row's longer reason for a set-aside error.
 * @param {string | null} why the classifier's reason code
 * @param {string | null} [utmSource] the visit's link tag, to name the app it came from
 */
export function asideWhy(why, utmSource = null) {
  const app = why === 'in_app_browser' ? utmName(utmSource) : null;
  const reason = REASON[why] ?? 'Errors marked this one not a problem.';
  return `${reason}${app ? ` This visit came from a link tagged ${app}.` : ''} Errors marks these not a problem, so there is nothing for you to fix.`;
}
