/**
 * WHAT THIS PRODUCT SAYS ABOUT AN INSTALL — the whole vocabulary, in one file.
 *
 * WHY IT EXISTS AS ITS OWN MODULE (2026-08-29). These four sentences used to be
 * RESTATED in `install-email-templates.ts` and again in the dashboard, closed by
 * a drift test rather than by a shared import — because `packages/db` cannot
 * import from an app, and a mail template that pulled a route module into the
 * digest cron would be a worse defect than a duplicated string.
 *
 * That reasoning was right about the direction and wrong about the fix. The
 * dependency runs `app -> packages/db` perfectly well — `apps/web` already
 * imports `alert-copy.ts` and `alerts.ts` directly — so the duplication never
 * had to exist. And it did what duplication does: MEASURED 2026-08-29, the two
 * copies of the "nothing has arrived" sentence had drifted apart in production.
 *
 *   digest    "Nothing has ever arrived from this workspace — that is an
 *              install problem, not a measurement." + "Every report will read
 *              zero until something arrives, and that is a fact about the
 *              install rather than about the site."
 *   dashboard "Nothing has ever arrived from this workspace. Every report will
 *   and MCP    read zero, and that is an install problem rather than a
 *              measurement."
 *
 * Same facts, two sentences, and an owner who read both was told the same thing
 * twice in two voices. The drift test that was supposed to catch it was pointed
 * at `apps/web-w7` — an app that was never deployed — so it passed while the
 * live surfaces disagreed.
 *
 * WHICH WORDING SURVIVED, AND WHY IT IS THE DIGEST THAT MOVED. Two of the three
 * surfaces — the Install room and the `cvl_install_verify` MCP tool — already
 * said the same thing; the digest was the outlier. Its pair also decomposes
 * differently from `SENDING`, which had the shape right all along: a short
 * headline sentence, a detail sentence, and the one-liner built by joining them.
 * Adopting that shape for NEVER and SILENT leaves both in-product surfaces byte
 * for byte as they ship today and moves the one surface that disagreed.
 *
 * SO THERE IS NO SECOND COPY TO KEEP IN STEP. The digest imports these; the
 * Install room imports these; the room's fault taxonomy imports these. A wording
 * change lands everywhere at once, which is the only version of "one vocabulary"
 * that survives contact with two teams.
 *
 *
 * THE RULE FOR EDITING THIS FILE: a sentence here may only state what the stored
 * row carries. "Nothing has arrived" is a count of zero, which is a fact. "Your
 * tag is broken" would be a diagnosis, which is not.
 */

/** The tag is sending, and what that entitles a reader to believe. */
export const INSTALL_SENDING = 'The tag is sending.';
export const INSTALL_SENDING_DETAIL = 'Reports over recent windows have data behind them.';

/**
 * Nothing has EVER arrived. An install problem, and the sentence says so rather
 * than leaving a reader to conclude their site has no visitors.
 */
export const INSTALL_NEVER = 'Nothing has ever arrived from this workspace.';
export const INSTALL_NEVER_DETAIL =
  'Every report will read zero, and that is an install problem rather than a measurement.';

/**
 * It sent before and has gone quiet. A DIFFERENT state from never, and the two
 * must not share a sentence: a recent window reading zero here means "nothing to
 * count", not "the numbers fell", and an owner who confuses those two makes a
 * business decision on a measurement that was never taken.
 */
export const INSTALL_SILENT = 'The tag sent before but nothing arrived in the last day.';
export const INSTALL_SILENT_DETAIL =
  'A report over a recent window will read zero because there is nothing to count, not because the numbers fell.';

/**
 * Only bot reports have arrived (`bot_filtered_only`, the archive MCP tool's
 * word): the tag ran — the tracker sent each report itself — and set every
 * visit aside as a crawler or an automated browser. Not broken, and not "a
 * person visited": the wizard, Install and Live all say this one thing.
 */
export const INSTALL_BOTS_ONLY = 'The tag is running, but every visit so far was a bot, and bots are not counted.';
export const INSTALL_BOTS_ONLY_DETAIL = 'Open your site in a normal browser and that visit will be counted.';

/**
 * CVL-500: a pressed homepage check found a tag address but no key it could read (our own legacy `?k=` or
 * `/k/<key>/` line, a preload link, another vendor's tracker.js, a malformed key). That says nothing about whose
 * it is, so it is never "another site's key" (install-verify.ts tag_key_unread).
 */
export const INSTALL_KEY_UNREAD = 'There is a tag on your homepage, but we could not read its key. The first visit that reaches us is the check.';
export const INSTALL_KEY_UNREAD_NEXT =
  'If the line came from somewhere else, replace it with this site’s line below.';

/**
 * CVL-500: nothing from a visitor has arrived, but the owner's own visits have (stored as internal and
 * left out of every report). The tag works; there is just no visitor yet. NOT "never": an owner told to
 * check an install that is working re-checks forever.
 */
export const INSTALL_OWN_VISITS = 'Your tag is working: we’ve seen your own visits (marked as you, not counted).';
export const INSTALL_OWN_VISITS_DETAIL = 'Waiting for your first visitor.';

/**
 * CVL-500: is the tag working, in the cases every surface names — the dashboard (tagState), the MCP tool
 * and the live door all derive it here, so none can call a working tag "never", or a stale one working.
 *   sending          a visitor's event (anything not marked as the owner's own) arrived in the last day
 *   silent           one arrived before, or the owner's own visit did, and nothing in the last day (master's
 *                    "quiet" — the same freshness rule for both)
 *   own_visits_only  no visitor ever, but the owner's own visit on the site's own host in the last day
 *   never            nothing at all has arrived from the site
 * [removed when published: a note that named a real site or a private business detail]
 * on our /try practice page internal; that proves the tag ran on OUR page, not the owner's site, so it is
 * not one (CVL-500 review).
 */
export type TagState = 'sending' | 'silent' | 'own_visits_only' | 'never';
export const TAG_STATES: readonly TagState[] = ['sending', 'silent', 'own_visits_only', 'never'];
export interface TagFacts {
  visitorsLastDay: boolean;
  visitorsEver: boolean;
  ownLastDay: boolean;
  ownEver: boolean;
}
export const tagStateOf = (f: TagFacts): TagState => {
  if (f.visitorsLastDay) return 'sending';
  if (f.visitorsEver) return 'silent';
  if (f.ownLastDay) return 'own_visits_only';
  return f.ownEver ? 'silent' : 'never';
};

/** CVL-500 review: the owner's own visit was the last thing seen, and it is more than a day old. Dated. */
export const ownVisitQuiet = (when: string): string =>
  `We last saw your tag on ${when}, on your own visit. Nothing has arrived in the last day.`;

/** What a re-check found when only the owner's own visits arrived in the last day: when, and how many. */
export const ownVisitsSeen = (when: string, events24h: number): string =>
  `Tag seen ${when} — ${events24h} ${events24h === 1 ? 'event' : 'events'} from your own visits in the last 24 hours, not counted. ${INSTALL_OWN_VISITS_DETAIL}`;

/**
 * CVL-500 A: the homepage carries a Convertlyft tag whose key belongs to a different site (detect's
 * `matchesWorkspace: false`). It looks installed and nothing it sends arrives here, so every surface (Home,
 * setup, Install) says this one thing and offers one next step: replace it with this site's tag.
 */
export const INSTALL_WRONG_KEY = 'Replace the tag: this one has another site’s key.';
export const INSTALL_WRONG_KEY_DETAIL = 'Nothing it sends reaches this site. Copy this site’s tag and put it where the old one is.';
/** Its one button: copies THIS site's line, unchanged. */
export const INSTALL_WRONG_KEY_COPY = 'Copy this site’s tag';
/** The step's short name where it is a link (Home's foot line). */
export const INSTALL_WRONG_KEY_ACT = 'Replace the tag';
/** Setup's step line when a tag is there but no real key could be read off it (INSTALL_KEY_UNREAD, short). */
export const INSTALL_KEY_STEP_UNREAD = 'A tag is on your homepage; we could not read its key';

/** The one-line form the dashboard renders, built from the pair rather than
 *  typed a third time. `sending` was already composed this way; `never` was not,
 *  which is exactly where the drift got in. */
export const installLine = (headline: string, detail: string): string => `${headline} ${detail}`;
