import { AGENT_ROWS } from '../../../../../packages/db/src/owner-words';
/**
 * PAGES › AI AGENTS — THE POLICY TABLE, IN THE THREE GROUPS (S15).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THREE GROUPS AND NOT ONE SWITCH
 * ────────────────────────────────────────────────────────────────────────────
 * The crawler splits every AI agent into training, search and asked-for,
 * because an owner answers them differently:
 *
 *   TRAINING          the page becomes weights. Nobody sends a visitor back.
 *   SEARCH            the page is indexed so an assistant can cite it.
 *                     Blocking this is choosing not to appear in the answer.
 *   ASKED FOR         somebody asked their assistant to open THIS page, now.
 *                     A block here refuses a visitor already at the door.
 *
 * A table that folds the last two together turns this into "block AI: yes or
 * no", which is how a site disappears from an assistant's answers while its
 * owner believes they opted out of a dataset. The groups exist so the screen
 * can ask three questions instead of one.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE CONFIRMATION IS ONE-TIME, AND A robots.txt CHANGE REOPENS IT
 * ────────────────────────────────────────────────────────────────────────────
 * An owner confirms his policy once. He is not asked again every week — a
 * Needs-you tile that never goes away is a tile people learn to ignore, and
 * the next one that matters is ignored with it.
 *
 * But the confirmation is about a SPECIFIC robots.txt. When that file changes
 * the policy he confirmed may no longer be the policy in force, and the most
 * common way this happens is somebody else on the team editing it. So the
 * acknowledgement is keyed to the file's fingerprint, and a different
 * fingerprint reopens the question — with the tile saying WHY it came back,
 * because "confirm this again" with no reason is the thing that teaches people
 * to click through without reading.
 */

/** The three, in the order the screen shows them: what an owner is most likely
 *  to want to keep comes first. */
export const AGENT_GROUPS = Object.freeze([
  {
    key: 'asked',
    title: 'Opened because someone asked',
    blurb:
      'A person told their assistant to open this page. Blocking these turns away a visitor who '
      + 'is already at the door.',
  },
  {
    key: 'search',
    title: 'Indexed so an assistant can cite you',
    blurb:
      'These read your pages so an assistant can point somebody at them. Blocking these is '
      + 'choosing not to appear in the answer.',
  },
  {
    key: 'training',
    title: 'Used for training',
    blurb:
      'These take your pages into a model. Nothing here sends anybody back to you, and blocking '
      + 'them is a decision plenty of owners make on purpose.',
  },
]);

/**
 * The matrix, in three groups.
 *
 * A ROW WHOSE PURPOSE WE DO NOT RECOGNISE IS KEPT, not dropped: the crawler's
 * agent list grows, and a table that silently omitted a new agent would be
 * telling an owner about a policy that has a hole in it. It lands in
 * `ungrouped` where it is visible.
 *
 * @param {Array<{agent?: string, purpose?: string}>} [matrix]
 */
export function groupAgents(matrix) {
  const groups = AGENT_GROUPS.map((group) => ({
    ...group,
    rows: (matrix ?? []).filter((row) => row?.purpose === group.key),
  }));
  const known = new Set(AGENT_GROUPS.map((g) => g.key));
  const ungrouped = (matrix ?? []).filter((row) => !known.has(row?.purpose));
  return { groups, ungrouped };
}

/**
 * What one row says about itself, without inventing a verdict.
 *
 * FOUR STATES, and the two absences are different. `not-probed` is a row we
 * chose never to send a request for — a control token that exists only to be
 * written in robots.txt is never live-testable, and there is nothing wrong
 * with that. `undetermined` is a request that WAS sent and did not come back
 * with an answer we can attribute to this agent rather than to our own
 * address. Collapsing them into "unknown" would hide which of the two is
 * something we could fix.
 *
 * @param {{robots_allows?: boolean, live_verdict?: string}} row
 */
export function rowState(row) {
  const robots = row?.robots_allows === true ? 'allowed' : row?.robots_allows === false ? 'blocked' : 'unknown';
  const live = row?.live_verdict ?? 'not-probed';
  return {
    robots,
    live,
    /** The one place the two disagree, which is the only row worth a colour. */
    contradiction: robots === 'allowed' && live === 'blocked',
  };
}

/**
 * A row's two states in words (S39: the free /agent-readiness tool prints this
 * table first; the room will print the same). Our words only: the robots.txt
 * line behind a verdict and the evidence a probe saw are the site's text and
 * are not shown with them.
 */
// CVL-798: the words live in owner-words.ts (AGENT_ROWS) so the MCP readout says the same.
export const ROBOTS_WORDS = AGENT_ROWS.robots;
/** CVL-798 (docs/GLOSSARY.md robotsUnread): robots.txt answered but could not be read (429, 5xx, a 3xx with no
 *  Location, a broken body) or did not answer. The crawler stays out (RFC 9309) and the scan asked as no agent.
 *  @param {{status: number|null}} read the scan's aiAccess.robotsRead */
export function robotsUnreadWords(read) {
  return `Your robots.txt could not be read on this scan (${read.status == null ? 'it did not answer' : `it answered ${read.status}`}), so which AI agents it allows is not known, and the scan asked as none of them.`;
}
export const LIVE_WORDS = AGENT_ROWS.live;
/** The one disagreement worth its own sentence (rowState's `contradiction`). */
export const CONTRADICTION_WORDS = 'robots.txt lets it in, and the server refused it anyway';

/**
 * Whether to ask the owner to confirm his AI policy.
 *
 * @param {{robotsFingerprint: string|null, acknowledgedFingerprint: string|null}} input
 * @returns {{ask: boolean, because: string}}
 */
export function confirmationState({ robotsFingerprint, acknowledgedFingerprint }) {
  if (!robotsFingerprint) {
    // NOT A QUESTION WE CAN ASK. Without the file there is no policy to
    // confirm, and asking anyway would be asking somebody to agree to
    // something neither of us has read.
    return { ask: false, because: 'We have not read this site’s robots.txt yet, so there is nothing to confirm.' };
  }
  if (!acknowledgedFingerprint) {
    return {
      ask: true,
      because: 'Have a look at who is allowed to read this site, and tell us it is what you want. We will only ask once.',
    };
  }
  if (acknowledgedFingerprint !== robotsFingerprint) {
    return {
      ask: true,
      // THE REASON IS THE POINT. "Confirm this again" with no reason is what
      // teaches people to click through without reading.
      because: 'Your robots.txt has changed since you confirmed this, so the policy you agreed to may no longer be the one in force.',
    };
  }
  return { ask: false, because: 'You confirmed this policy, and robots.txt has not changed since.' };
}

/**
 * INFORMATIONAL ONLY, and labelled as such on the screen.
 *
 * `llms.txt` presence is reported as a fact and nothing follows from it: the
 * crawler's own note records that there is no solid public evidence these
 * agents read it, and a recommendation built on that would be selling work on
 * the strength of a convention. Same for the rest of the discovery files and
 * for whether the page has content without JavaScript — both are things an
 * owner may want to know and neither is a defect.
 *
 * @param {{llms_txt?: {present?: boolean|null, url?: string|null},
 *   markdown?: boolean|null, content_without_js?: boolean|null}} [report]
 */
export function discoveryFacts(report) {
  const facts = [];
  const llms = report?.llms_txt?.present;
  facts.push({
    key: 'llms-txt',
    label: 'llms.txt',
    // null is "we did not look", and it is not "no".
    value: llms === null || llms === undefined ? null : llms,
    note: 'Reported because you may want to know. Nothing follows from it either way — there is no '
      + 'solid public evidence that these agents read it.',
  });
  facts.push({
    key: 'content-without-js',
    label: 'Readable without JavaScript',
    value: report?.content_without_js ?? null,
    note: 'Most assistants do not run JavaScript. A page whose words only appear after it runs is a '
      + 'page they see empty.',
  });
  facts.push({
    key: 'markdown',
    label: 'Markdown for machine readers',
    value: report?.markdown ?? null,
    note: 'Some sites serve a plain-text copy for assistants. Reported, not recommended.',
  });
  return facts;
}
