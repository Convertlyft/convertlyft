// WHAT THE LIVE PAGE SAYS AROUND ITS LIST (redesign, audit 2026-09-30).
//
// Each sentence is built from what /live and /events-recent returned and from
// nothing else. Where the page cannot know, it says less, never more.

import { INSTALL_BOTS_ONLY_DETAIL } from '../../../../../packages/db/src/install-copy';
import { eventTime, NOW_MINUTES, LIVE_POLL_MS, realEvents } from './liveStaleness';
import { ageInSentence, backTo, compactNumber, siteClock, fullNumber, percent, plural, quietFor } from './liveFormat';
import { zoneWords } from './reportZone';
import { RESULTS, aOrAn } from '../../../../../packages/db/src/owner-words';

/**
 * How long a site may go without a real visit before the page says which kind
 * of quiet it is. The watch rule's own threshold ("Nothing has reached us from
 * this site", QUIET_HOURS in packages/db/src/watch-rules.ts) — kept the same so
 * the page and the alarm cannot disagree. It no longer decides anything green.
 */
export const QUIET_HOURS = 12;

const HOUR = 3_600_000;

/** One line per card title, with its time window: what the dotted underline opens. */
export const CARD_DEFINITIONS = {
  // peopleNow's rule, word for word: any real event in the window, bots out.
  people: `People who viewed, clicked, scrolled or left a page in the last ${NOW_MINUTES} minutes. Bots are not counted.`,
  // The site's midnight (K3): read when shown, so a site switch changes the words.
  get visitors() { return `Different people since midnight, ${zoneWords()}. One person can make several visits.`; },
  get paid() { return `Visits whose first page came from an ad click. Since midnight, ${zoneWords()}. The rest came direct or another way.`; },
  get converted() { return `Visits that reached the step set up to count as ${aOrAn(RESULTS.unknown.one)}. Since midnight, ${zoneWords()}.`; },
};

/** Card A's line under the figure. */
export function peopleSub({ here, newestMs, now }) {
  if (here > 0) return `Active in the last ${NOW_MINUTES} minutes`;
  if (newestMs == null) return 'No real visits yet';
  return `Last visit ${ageInSentence(newestMs, now)}`;
}

/**
 * The lines under today's three cards, from /live. /live counts paid and
 * direct only (live-sql.mjs), so the rest is "another way", never a guessed mix.
 */
export function cardSubs(live) {
  const sessions = Number(live?.sessions ?? 0);
  const paid = Number(live?.paid ?? 0);
  const direct = Number(live?.direct ?? 0);
  const conversions = Number(live?.conversions ?? 0);
  const other = sessions - paid - direct;
  let paidSub = 'No visits yet today';
  if (sessions > 0) {
    const parts = [`${percent(paid / sessions)} of today’s visits`];
    parts.push(direct > 0 ? `${compactNumber(direct)} came direct` : 'none came direct');
    if (other > 0) parts.push(`${compactNumber(other)} came another way`);
    paidSub = parts.join(' · ');
  }
  return {
    visitors: `${compactNumber(sessions)} ${plural(sessions, 'visit')} since midnight`,
    paid: paidSub,
    converted: conversions > 0 && sessions > 0
      ? `${percent(conversions / sessions)} of today’s visits`
      : `${compactNumber(conversions)} can also mean nothing on this site counts as ${aOrAn(RESULTS.unknown.one)} yet.`,
  };
}

/**
 * What the converted card's 0 line opens (owner decision 2026-10-04). Said from
 * what the code does, for every site alike — /live carries no mapping, so no
 * site's own conversion is named: LIVE_SQL counts today's sessions flagged
 * `converted`; ingest flags a session when one of its events resolves, through
 * the site's own mappings, to the stage keyed `purchase`, and the flag never
 * clears (sessions-issues.ts), so a visit counts once.
 */
export const CONVERSION_TIP =
  `A visit counts when it reaches the step set up to count as ${aOrAn(RESULTS.unknown.one)}. ` +
  'Each visit counts once, however many times it gets there. 0 means no visit since midnight ' +
  `has reached that step, or that nothing on this site is set up to count as ${aOrAn(RESULTS.unknown.one)} yet.`;

/** CONVERSION_TIP while the card shows its 0 line (cardSubs), null while it shows a share. */
export function convertedTip(live) {
  const sessions = Number(live?.sessions ?? 0);
  const conversions = Number(live?.conversions ?? 0);
  return conversions > 0 && sessions > 0 ? null : CONVERSION_TIP;
}

/**
 * The caption beside Pause: when the page last read, not a status word.
 * `status` is liveLabel()'s answer, which already decides paused and failing.
 * Null before the first answer (the header shows a placeholder then).
 *
 * @param {{ status: string | null, readAt: number | null, pausedAt?: number | null }} input
 */
export function headerCaption({ status, readAt, pausedAt = null }) {
  if (readAt == null) return null;
  if (status === 'paused') return { text: `Paused at ${siteClock(pausedAt ?? readAt)} — nothing updates until you resume`, warn: false };
  if (status === 'not updating') return { text: `Not updating since ${siteClock(readAt)}`, warn: true };
  // No-break spaces: "every 10 seconds" never wraps apart (it did at 390, next to Pause).
  return { text: `Updated ${siteClock(readAt)} ${zoneWords()} · every ${LIVE_POLL_MS / 1000} seconds`, warn: false };
}

/**
 * L4: what the Live page shows after a read lands. /events-recent and /live are two reads now, landing
 * moments apart; a visit is "new" against the previous visits read only, so /live landing after it
 * does not take the highlight away.
 * @param {any} old the previous result, or null
 * @param {{ recent: any, live: any, at: number }} next
 */
export function nextRead(old, { recent, live, at }) {
  // A bot report is not a person (the server leaves them out; this is the belt).
  const events = realEvents(recent.events);
  const ids = new Set(events.map((e) => e.session).filter(Boolean));
  let fresh = new Set();
  if (old && old.recent === recent) fresh = old.fresh;
  else if (old) fresh = new Set([...ids].filter((id) => !old.ids.has(id)));
  return {
    recent,
    events,
    bots: recent.bots,
    // Absent = a server that does not report bots: then nothing is claimed about them.
    lastBot: 'lastBot' in recent ? recent.lastBot : undefined,
    live,
    at,
    ids,
    fresh,
  };
}

/**
 * Under the cards, when no real person has come for QUIET_HOURS: which kind of
 * quiet it is, from what did arrive. `lastBot` is the server's newest bot report
 * newer than every real event (or null); `undefined` means the server did not
 * say, and then nothing is claimed about bots either way.
 *
 * @returns {null | { tone: 'info' | 'warn', text: string, install?: true }}
 */
export function quietNote({ events, lastBot, now }) {
  let newestReal = null;
  for (const e of events ?? []) {
    if (e.key === 'bot_filtered') continue;
    const ms = eventTime(e);
    if (!Number.isNaN(ms) && (newestReal === null || ms > newestReal)) newestReal = ms;
  }
  const hours = (ms) => (now - ms) / HOUR;
  if (newestReal !== null && hours(newestReal) < QUIET_HOURS) return null;
  const realPart = newestReal !== null ? `No real visits in the last ${quietFor(hours(newestReal))}.` : 'No real visits have reached us yet.';
  if (lastBot === undefined) return newestReal === null ? null : { tone: 'info', text: realPart };
  const botMs = lastBot ? eventTime(lastBot) : null;
  if (newestReal === null && botMs === null) return null;
  const newestAny = Math.max(newestReal ?? -Infinity, botMs ?? -Infinity);
  if (hours(newestAny) >= QUIET_HOURS) {
    return { tone: 'warn', text: `Nothing has reached us from this site for ${quietFor(hours(newestAny))}.`, install: true };
  }
  const bh = hours(botMs);
  const botAgo = bh < 1 ? `${Math.floor(bh * 60)} min ago` : `${Math.floor(bh)} ${plural(Math.floor(bh), 'hour')} ago`;
  // Only bots so far (bot_filtered_only): the same next step the wizard and Install give.
  const next = newestReal === null ? ` ${INSTALL_BOTS_ONLY_DETAIL}` : '';
  return {
    tone: 'info',
    text: `${realPart} The tracker is still working — it reported a bot ${botAgo} — so this looks like a quiet site, not a broken install.${next}`,
  };
}

/** "the latest 60 things we recorded": the one limit every number on the list shares. */
export const windowPhrase = (n) => `the latest ${n} ${plural(n, 'thing')} we recorded`;

/** "From the latest 60 things we recorded, back to 15:33 today." — the list's one limit line. */
export function listCaption(events, now) {
  const times = (events ?? []).map(eventTime).filter((ms) => !Number.isNaN(ms));
  if (!times.length) return null;
  return `From ${windowPhrase(times.length)}, back to ${backTo(Math.min(...times), now)}.`;
}

/** The list's header at its cap: "650 people on the site now · showing the 50 most recent". */
export function cappedCaption(hereNow, shown) {
  return `${compactNumber(hereNow)} ${plural(hereNow, 'person', 'people')} on the site now · showing the ${shown} most recent`;
}

/** Under the list: what was set aside. Null when nothing was, or the server did not say. */
export function botLine(bots) {
  if (!Number.isInteger(bots) || bots <= 0) return null;
  return `${fullNumber(bots)} bot ${plural(bots, 'page load')} in this window ${plural(bots, 'was', 'were')} set aside and ${plural(bots, 'is', 'are')} not counted.`;
}

/** Under a capped list: "and 600 more people on the site now". */
export const morePeopleLine = (n) => `and ${compactNumber(n)} more ${plural(n, 'person', 'people')} on the site now`;

/** The pill new visits wait behind while the list is held. */
export const waitingPill = (n) => `${n} new ${plural(n, 'visit')} · Show`;
