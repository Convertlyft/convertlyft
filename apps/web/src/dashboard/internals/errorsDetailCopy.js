// Every word one error's page says (Task 19 of the Errors room epic; docs/design/errors-room-2026-09-25.md
// §9.2, §7, §9.3, §11). The sibling of errorsCopy.js, which the list owns and which this would have
// pushed past the 500-line limit; the shared words (lanes, kinds, statuses, units) are imported from
// there, never restated. apps/web/tests/errors-issue-detail.test.ts pins these.
//
// NO NUMBER IS MADE HERE. Every figure is handed in from GET /connect/errors/issue
// (apps/connect-server/lib/error-brief-routes.ts) and these functions only choose the words around it.
// The verdict's words are Task 10's own (packages/db/src/error-verdict.ts), imported verbatim.

import { BASELINE_DAYS, VERDICT_WORDS } from '../../../../../packages/db/src/error-verdict';
import { KIND_LABEL, LANES, PILE_REASONS, STATUSES, countLine, dayLabel, full, shownStatus } from './errorsCopy';
import { RIGHT_LABELS } from './team-logic';
import { shortDay } from './errorsList';
import { ERROR_LANES, ERROR_STATES } from '../../../../../packages/db/src/owner-words';

/** The short ref every rendering prints (Ruling R3): `CVL-E` and the first 8 hex of the fingerprint. */
export const refOf = (fingerprint) => `CVL-E${String(fingerprint ?? '').toLowerCase().slice(0, 8)}`;

export const BACK = 'All errors';
export const NO_RIGHT_TO_OPEN =
  `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can open an error's page.`;
/** CVL-388 S20-0 (QA-016): what a view-only seat reads above an error's page, in place of a refusal. */
export const VIEW_ONLY_LINE =
  `You can look at this error. Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can mark it fixed or not a problem.`;
export const MEASURED = 'measured';
// Instants are written in the workspace's own zone since the page's redesign: errorsDetailWords.js `instantIn`.

// ---------------------------------------------------------------------------- whose code, and why ---

const PILE = Object.fromEntries(PILE_REASONS.map((r) => [r.key, r.label]));
export const OWNER_WORD = {
  yours: LANES.yours,
  apps: LANES.apps,
  platform: LANES.platform,
  unknown: "We don't know yet",
  ours: PILE.ours,
  browser: PILE.browser,
  network: PILE.network,
};

/** Who placed it (migration 0174 `owner_source`). The model's placement is modelled and always says so (§4.4). */
export const OWNER_SOURCE = { rule: 'Placed by our rules', owner: 'You said so', estimate: 'estimated', judged: ERROR_LANES.judgedBy };

/** The classifier's reason codes (packages/db/src/error-owner.ts), in plain words. */
export const REASON_WORDS = {
  judged: ERROR_LANES.judgedWhy, // CVL-779 item 2: our team's grade set the owner (0562).
  site_host: "It was thrown from a file on your own site's address.",
  shopify_theme: "It was thrown from your store's theme, which Shopify serves from its own address. You can change your theme.",
  site_5xx: "Your own server answered with an error, so the fix is on the server, not in your site's code.",
  platform_path: 'The file belongs to the platform your site runs on.',
  app_path: 'The file belongs to an app or plugin you added.',
  learned_signature: 'An owner told us whose code files at this address are.',
  ours: "It came from Convertlyft's own tag.",
  extension: 'It came from a browser extension.',
  in_app_browser: "It happened inside an app's built-in browser.",
  benign: 'Browsers raise this message on their own; it is not a fault in a site’s code.',
  old_browser: 'It happened only in a browser too old for the site.',
  network_abort: 'It never got an answer: the visitor left, or lost signal.',
  no_match: 'Nothing we check could place it.',
};

// --------------------------------------------------------------------------------------- status ---

const SET_ASIDE_FORM = {
  forever: 'Not a problem, for good',
  until_escalating: 'Not a problem unless it gets worse',
  by_rule: 'Not a problem, by your rule',
};
const day = (iso) => dayLabel(String(iso ?? '').slice(0, 10));
const isCount = (n) => Number.isInteger(n) && n >= 0;
/** A set-aside `until_condition`, from the payload's own date and count: "until 7 Oct 2026", never "your condition". */
export function untilWords({ until, events }) {
  if (until && isCount(events)) return `until ${day(until)}, or once it happens ${events} more times`;
  if (until) return `until ${day(until)}`;
  if (isCount(events)) return `until it happens ${events} more times`;
  return 'for a while';
}

/** The issue's state, icon key + word + severity (§7.1): never a colour on its own. */
export function statusOf(issue) {
  if (issue.mergedInto) return { key: 'merged', word: `Merged into ${refOf(issue.mergedInto)}`, severity: 'info' };
  if (issue.setAside) {
    const form = issue.substatus === 'until_condition'
      ? `Not a problem ${untilWords({ until: issue.snoozeUntil, events: issue.snoozeEvents })}`
      : SET_ASIDE_FORM[issue.substatus];
    // The reason is said once, in the rail (error-detail redesign, change 13); the chip says only that it is set aside.
    const word = PILE[issue.owner] ? 'Not a problem' : (form ?? 'Not a problem');
    return { key: 'ignored', word, severity: 'info' };
  }
  if (shownStatus(issue) === 'confirmed_fixed') return { key: 'stayed_fixed', word: VERDICT_WORDS.stayed_fixed, severity: 'win' };
  // Fix batch m3–4, #6: the route's `quiet` — ongoing, and not seen for more than 7 days. Its last day is
  // the point, so the word carries it; neutral, because nothing is leaking while it is quiet.
  if (shownStatus(issue) === 'quiet') {
    // The day alone (no clock here): the rail's Seen block says how long, and the year where it differs.
    return { key: 'quiet', word: `Quiet since ${shortDay(String(issue.lastSeen ?? '').slice(0, 10), null)}`, severity: 'info' };
  }
  const s = STATUSES.find((x) => x.key === shownStatus(issue));
  return s ? { key: s.key, word: s.word, severity: s.severity } : { key: 'unknown', word: 'Open', severity: 'info' };
}
/** The status chip's label: the word and the count, in the kind's own unit (§7.1: icon + word + count). */
export const statusWithCount = (word, kind, n) => `${word} · ${countLine(kind, n)}`;

// --------------------------------------------------------------------------------- the verdict ---

const CAN_T_CALL = {
  no_events:
    `We can't call this one: it wasn't seen on a page we could name in the ${BASELINE_DAYS} days before the fix, ` +
    'so there is no old rate to compare against.',
  no_visits:
    `We can't call this one: the pages it happened on had no visits in the ${BASELINE_DAYS} days before the fix, ` +
    'so there is no old rate to compare against.',
};
const IF_AGAIN = `If it happens again, it moves to ${ERROR_STATES.regressed}.`;
export const ESTIMATE_TAG = 'estimated — from the rate before the fix';
const visitsWord = (n) => `${full(n)} ${n === 1 ? 'visit' : 'visits'}`;
const timesWord = (n) => `${full(n)} ${n === 1 ? 'time' : 'times'}`;
/* [removed when published: a note that named a real site or a private business detail] */
export const watchingLine = (v) => {
  if (!Number.isInteger(v?.visits)) return '';
  return v.seen ? `Seen ${timesWord(v.seen)} in the ${visitsWord(v.visits)} to its pages since the fix. ` : `Not seen in the ${visitsWord(v.visits)} to its pages since the fix. `;
};

/**
 * The lifecycle verdict (§7.3–7.4) from the payload's `verdict` (a fix on the clock) or, once the sweep
 * has closed it, from the stored status. Null when no fix was ever marked. `estimate` is set only when a
 * modelled figure is shown; `offerLive` puts "It's live" beside "Seen after the merge".
 */
export function verdictView(detail) {
  const v = detail?.verdict;
  const issue = detail?.issue ?? {};
  if (v?.state === 'quiet' && v.noRate) {
    return { key: 'cant_call', word: 'Quiet since the fix', severity: 'info', sentence: `${CAN_T_CALL[v.noRate] ?? CAN_T_CALL.no_events} ${IF_AGAIN}` };
  }
  if (v?.state === 'quiet') {
    return {
      key: 'quiet',
      word: VERDICT_WORDS.quiet,
      // A wait, not a leak: amber is only for a leak or a warning (voice.md), so the wait is neutral.
      severity: 'info',
      // CVL-388 S20-3: the watch in visits, the count first; the call is still the rate's (modelled, so estimated).
      // QA-068: both numbers in times, so the owner can read them.
      sentence: `${watchingLine(v)}Before the fix, that many visits would have shown it about ${timesWord(Math.round(v.expected * 10) / 10)}. ` +
        `When that reaches ${timesWord(v.needed)} and it still hasn't happened, we call it ${VERDICT_WORDS.stayed_fixed}.`,
      estimate: ESTIMATE_TAG,
    };
  }
  if (v?.state === 'seen_after_merge') {
    return {
      key: 'seen_after_merge',
      word: VERDICT_WORDS.seen_after_merge,
      severity: 'warn',
      sentence: 'A fix was merged, and a merge is not a deploy, so the old code may still be serving. If the fix is on your site now, say so and visits count from then.',
      offerLive: true,
    };
  }
  if (v?.state === 'stayed_fixed' || (!v && issue.status === 'resolved' && issue.substatus === 'stayed_fixed')) {
    return { key: 'stayed_fixed', word: VERDICT_WORDS.stayed_fixed, severity: 'win', sentence: `Enough visits reached its pages since the fix that we would have seen it, and we didn't. ${IF_AGAIN}` };
  }
  if (v?.state === 'came_back' || (!v && issue.status === 'regressed')) {
    return { key: 'came_back', word: VERDICT_WORDS.came_back, severity: 'broken', sentence: 'It happened again after it was fixed.' };
  }
  return null;
}

// ------------------------------------------------------------------------------- the properties ---

export const RAIL = {
  status: 'Status',
  owner: 'Whose code',
  why: 'Why we say that',
  kind: 'Kind',
  firstSeen: 'First seen',
  lastSeen: 'Last seen',
  counted: 'Counted',
  visits: 'Visits',
  people: 'People',
  browser: 'Browser',
  page: 'Page',
  release: 'Release',
  ref: 'Reference',
};
export const kindWord = (kind) => KIND_LABEL[kind] ?? KIND_LABEL.exception;
export const visitsLine = (n) => (n === 1 ? '1 visit' : `${full(n)} visits`);
/**
 * The counts' window, from the payload's own days and timezone — the Errors list's range, in the
 * workspace's days (fix batch m3–4, #3). A payload from before that names UTC days, as it counted them.
 */
export const windowLine = (counts) => (counts?.fromDay && counts?.toDay && counts?.timezone
  ? `${dayLabel(counts.fromDay)} to ${dayLabel(counts.toDay)}, ${counts.timezone} days`
  : `${dayLabel(String(counts?.from ?? '').slice(0, 10))} to ${dayLabel(String(counts?.to ?? '').slice(0, 10))}, UTC days`);

// ------------------------------------------------------------------------------------ the chart ---

export const chartTitle = (kind) => (kind === 'exception' ? 'Times it happened, per day' : 'Page loads it hit, per day');
export const CHART_NONE = 'It has not happened in this window.';
const FIX_LABEL = {
  button: 'Fix live — you said so',
  mcp: 'Fix live — your AI tool said so',
  pr_merged: 'Fix merged',
  commit: 'Fix committed',
};
export const fixMarkerLabel = (source) => FIX_LABEL[source] ?? 'Fix';
/** This issue's own marker row once "came back" has spent the marker (the table's source: button or release). */
export const earlierFixLabel = (source) => (source === 'release' ? 'Earlier fix (merged)' : 'Earlier fix (live)');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Another change on the site in this window (`change_markers`): a release, another fix, or the owner's own button. */
export function changeMarkerLabel(marker) {
  const note = typeof marker?.note === 'string' ? marker.note.trim() : '';
  if (/^CVL-E[0-9a-f]{8}$/i.test(note)) return `Fix for ${note}`;
  if (marker?.source === 'release') return note ? `Release ${clip(note, 24)}` : 'Release';
  return note ? `Change: ${clip(note, 24)}` : 'You marked a change';
}

// ------------------------------------------------------------------------------------ the stack ---

export const STACK_TITLE = 'Where it breaks';
export const ANONYMOUS = '(anonymous)';
export const STACK_NONE = "The browser sent no stack for this one, so we can't point at a line.";
export const requestLine = (kind, status, url) =>
  kind === 'request'
    ? `This request failed${Number.isInteger(status) ? ` with ${status}` : ''}: ${url}`
    : `This file didn't load: ${url}`;
const FRAME_REASON = {
  'not symbolicated — frame not found in map': "Your source map doesn't cover this line.",
  'not symbolicated — frame carries no file or line': "The browser didn't say which file or line this was.",
  'not symbolicated — event carries no release tag': "This error carries no release, so an uploaded source map can't be matched to it.",
};
/** Why a frame shows minified code. The detail's own reasons are already plain words and pass through. */
export const frameReason = (reason) => FRAME_REASON[reason] ?? reason;
export const MINIFIED = 'As the browser ran it';
export const BREADCRUMBS_TITLE = 'Just before it happened';
export const BREADCRUMBS_NONE = 'Nothing was recorded just before it.';
// Each step's kind as a word (error-detail redesign, change 14: no raw code reaches the owner).
const CRUMB = {
  pageview: 'Page view', click: 'Click', rage_click: 'Repeated clicks', fetch: 'Request', xhr: 'Request', scroll: 'Scrolled',
  resource_error: "File didn't load",
};
export const crumbKind = (k) => CRUMB[k] ?? (String(k).startsWith('console.') ? 'Console' : k);
/** "-3.2s" (seconds from the error, the brief's own field) → "3.2 s before". */
export function crumbWhen(at) {
  const m = /^(-?)(\d+(?:\.\d+)?)s$/.exec(String(at ?? ''));
  if (!m) return '';
  if (Number(m[2]) === 0) return 'at the same moment';
  return m[1] === '-' ? `${m[2]} s before` : `${m[2]} s after`;
}

// ------------------------------------------------------------------------------------ the doors ---

export const DOORS_TITLE = 'Get it fixed';
/** The four renderings of the brief (§10), by the payload's own keys. */
export const RENDERING_LABEL = {
  aiShort: 'For an AI, short',
  aiFull: 'For an AI, in full',
  ticket: 'A developer ticket',
  appMaker: 'For whoever built it',
};
// CVL-388 S21 (owner grill Q25): the hand-off's two plain names — Copy for your developer · Fix it with your AI.
export const COPY_PRIMARY = 'Copy for your developer';
export const COPY_CHEVRON = 'Copy';
export const COPY_CHEVRON_LABEL = 'Choose which write-up to copy';
export const COPY_FAILED = "Your browser didn't let us copy. Open the write-up below and copy it from there.";
export const SEE_WRITE_UP = 'See the write-up';
export const HIDE_WRITE_UP = 'Hide the write-up';
export const WRITE_UP_SCRUBBED =
  'Built from what we captured. Email addresses, card numbers and anything that looked personal were removed first.';

export const DEEP_TITLE = "Open it in a developer's tool";
export const DEEP_INTRO = 'The write-up is filled in for you. Nothing sends by itself.';
export const DEEP_LABEL = { claude_code_web: 'Claude Code on the web', claude_cli: 'Claude Code app', cursor: 'Cursor', codex: 'Codex' };
export const deepLinkExpiry = (link) =>
  link?.expiresAt
    ? `They carry a link to the full write-up, which stops working on ${dayLabel(String(link.expiresAt).slice(0, 10))}.`
    : 'They carry the short write-up only.';

export const MCP_TITLE = 'Fix it with your AI';
export const mcpIntro = (ref) =>
  `In the AI app you have connected to Convertlyft, ask it to fix ${ref}. It reads the write-up itself, signed in, and tells you the change before it makes it. Not connected yet? Add Convertlyft to it once:`;
export const MCP_LABEL = { lovable: 'Open in Lovable', replit_mcp: 'Add Convertlyft to Replit' };

export const DRAFT_TITLE = 'Let us write the fix';
export const DRAFT = 'Draft a fix';
/** In order (fix round 1, ruling a): we draft, you look it over here, we open it as a draft pull request. */
export const DRAFT_INTRO =
  "We draft a small change to the files in this error's stack. You look it over here, and if you want it, we open it as a draft pull request on your repository. Nothing is merged: someone on your side does that.";
export const DRAFT_NO_RIGHT =
  `Only the owner, or someone the owner gave the ${RIGHT_LABELS.repo_write} and ${RIGHT_LABELS.ai_spend} rights, can draft a fix.`;
export const DRAFTING = 'Drafting…';
const some = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const LOOK_IT_OVER = 'Look it over below; nothing opens on your repository until you open it.';
/** What POST /connect/errors/draft-fix queued, from its own answer (Task 16): the files and lines it changes. */
export const draftDone = (files, lines) =>
  `Drafted a change to ${some(files.length, 'file', 'files')}, ${some(lines, 'line', 'lines')}: ${files.join(', ')}. ${LOOK_IT_OVER}`;
export const DRAFT_DONE = `Drafted. ${LOOK_IT_OVER}`;

// The drafted fix, queued for the owner (Task 16's proposal; its approval opens the draft pull request).
export const PROPOSAL_TITLE = 'A drafted fix, waiting for you';
export const proposalSummary = (files, lines) =>
  files.length > 0 && Number.isInteger(lines) ? `A change to ${some(files.length, 'file', 'files')}, ${some(lines, 'line', 'lines')}: ${files.join(', ')}.` : null;
export const PROPOSAL_NOTE =
  'Nobody has run this code, so read it first. Opening it makes a draft pull request on your repository; nothing is merged until someone on your side merges it.';
export const OPEN_AS_PR = 'Open as a draft pull request';
export const OPENING = 'Opening…';
export const DISMISS = 'Dismiss';
export const DISMISSED = 'Dismissed. You can draft another.';
export const OPENED = 'Opened as a draft pull request.';
export const ALREADY_OPEN_PR = 'This fix is already open as a draft pull request.';
export const SEE_PR = 'See it on GitHub';
export const NOT_OPENED = 'It was approved, but no pull request was opened, so nothing changed on your repository.';
export const OPEN_NO_RIGHT =
  `Only the owner, or someone the owner gave the ${RIGHT_LABELS.repo_write} right, can open it on your repository.`;

// ------------------------------------------------------------------------------------- the menu ---

export const MENU_LABEL = 'More actions';
/** A held write (the undo toast is open): what it is, and that it has not gone yet (fix round 1, b). */
export const pendingLine = (word) => `${word} Not sent yet: you can still undo it.`;
/** The three set-aside forms (§7.1). `until_condition` is sent as a date a week out. */
export const SET_ASIDE_CHOICES = [
  { form: 'until_escalating', label: 'Not a problem, unless it gets worse', done: 'Marked not a problem, unless it gets worse.' },
  { form: 'until_condition', label: 'Not a problem for a week', done: 'Marked not a problem for a week.' },
  { form: 'forever', label: 'Not a problem, for good', done: 'Marked not a problem, for good.' },
];
export const LIKE_THIS = 'Everything like this is not a problem…';
export const MERGE = 'Merge into a similar error…';
export const UNMERGE = 'Unmerge';
export const LIVE = "It's live";
export const LIVE_WHY = 'The fix is on your site now';
export const LIVE_DONE = 'Marked as live. From now on, visits to its pages count toward calling it fixed.';
export const UNMERGED_DONE = 'Unmerged. It stands on its own again.';
/** CVL-388 S20-3: the reports joined into this one (errors-seer.md item 9), and the owner's undo. */
export const joinedLine = (joined) => {
  const n = joined.length;
  const ours = joined.filter((j) => j.auto).length;
  const who = ours === n ? 'We joined' : ours === 0 ? 'You joined' : 'Joined';
  return `${who} ${n === 1 ? '1 more report' : `${n} more reports`} of the same problem into this one: the same words, from the same file.`;
};
export const SEPARATE = 'Separate';
export const separatedDone = (ref) => `Separated ${ref}. It stands on its own again.`;
export const mergedDone = (fingerprint) => `Merged into ${refOf(fingerprint)}.`;
export const openRef = (fingerprint) => `Open ${refOf(fingerprint)}`;
export const BROUGHT_BACK = 'Brought back.';
export const CANCEL = 'Cancel';

export const LIKE_THIS_TITLE = 'Everything like this is not a problem';
export const LIKE_THIS_INTRO =
  'Pick one. It marks the open errors that match it now as not a problem, and new ones as they arrive. You can remove it in Settings, and everything it marked comes back.';
export const LIKE_THIS_NONE = 'There is nothing in this error we can make a rule from.';
export const LIKE_THIS_CONFIRM = 'Mark them not a problem';
export const likeThisMessage = (message) => `Errors saying “${message}”`;
export const likeThisHost = (host, kind) =>
  kind === 'exception' ? `Errors from scripts on host ${host}` : `Files and requests that fail on host ${host}`;
export const ruleMade = (n) =>
  n === 0
    ? 'Rule made. Nothing open matched it just now; new errors like this are marked not a problem as they arrive.'
    : `Rule made. It marked ${n} open ${n === 1 ? 'error' : 'errors'} not a problem just now, and marks new ones like ${n === 1 ? 'it' : 'them'} as they arrive.`;
/** The held toast, before the rule is sent: what it will match, never a count it has not measured yet. */
export const ruleHeld = (label) => `Marking not a problem: ${label.charAt(0).toLowerCase()}${label.slice(1)}.`;
export const RULE_MADE = 'Rule made.';

export const MERGE_TITLE = 'Merge into a similar error';
export const MERGE_INTRO =
  'These look like the same problem: the same kind, and the same message or the same place in the code. Once merged, this error counts there. You can unmerge it.';
export const MERGE_NONE = 'We found nothing similar enough to suggest.';
export const SIMILAR_WHAT = 'the suggestions need';
export const MERGE_INTO = 'Merge into this one';
/** A suggestion's count is its stored all-time total, so it says "in all". */
export const similarCount = (countLine) => `${countLine} in all`;

// ------------------------------------------------------------------------------ Settings: rules ---

export const RULES_NO_RIGHT =
  `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can see and change these rules.`;
export const ruleSentence = (rule) =>
  rule?.match === 'host' ? `Errors from scripts and files on host ${rule.value}` : `Errors saying “${rule?.value ?? ''}”`;
/** `match_count` counts matching EVENTS from the day the rule was made (error-ingest.ts), not issues. */
export const ruleCount = (n, createdAt) =>
  `Matched ${n} ${n === 1 ? 'time' : 'times'} since you made it on ${dayLabel(String(createdAt ?? '').slice(0, 10))}.`;
export const RULE_REMOVE = 'Remove';
export const RULE_REMOVE_ASK = 'Remove this rule? What it marked not a problem comes back.';
export const RULE_KEEP = 'Keep it';
export const ruleRemoved = (n) =>
  n === 0
    ? 'Rule removed. Nothing it had marked was still marked not a problem.'
    : `Rule removed. ${n} ${n === 1 ? 'error it had marked not a problem is' : 'errors it had marked not a problem are'} back.`;
export const RULE_REMOVE_FAILED = 'The rule was not removed. Try again in a moment.';

// ---------------------------------------------------------------------------------- the timeline ---

export const TIMELINE_TITLE = 'What happened to this error';
const FIX_MARKER_LINE = {
  button: 'You said the fix is live',
  mcp: 'Your AI tool said the fix shipped',
  pr_merged: 'A pull request that fixes it was merged',
  commit: 'A commit that fixes it reached your main branch',
};
const whyOf = (key) => (STATUSES.find((s) => s.key === key)?.why ?? '').toLowerCase();
const SET_ASIDE_HOW = { forever: 'for good', until_escalating: 'unless it gets worse' };
/** Why an `until_condition` set-aside ended, from the sweep's own row: the count it reached, or the date. */
function backFromCondition(d) {
  if (isCount(d.events) && isCount(d.eventsSince) && d.eventsSince >= d.events) return `Back from Not a problem: it happened ${d.eventsSince} more times`;
  return d.until ? `Back from Not a problem on ${day(d.until)}, as you asked` : 'Back from Not a problem';
}

/** One activity row's sentence, or null for a row an owner has no use for (a failed model call, a kind we do not know). */
export function activityLine(row) {
  const d = row?.detail && typeof row.detail === 'object' ? row.detail : {};
  switch (row?.kind) {
    case 'state':
      // `unknown` is the ABSENCE of a placement, so it cannot be dropped into a sentence that
      // asserts one ("placed in We don't know yet"). It says what the rail says, in the rail's words.
      if (row.from == null && d.owner === 'unknown') return 'First seen — nothing we check could place it';
      // A failing server is not code (error-detail redesign): the rail and the timeline both say "Your server".
      if (row.from == null && d.reason === 'site_5xx') return 'First seen — placed in Your server';
      if (row.from == null) return OWNER_WORD[d.owner] ? `First seen — placed in ${OWNER_WORD[d.owner]}` : 'First seen';
      if (row.to === 'ignored') {
        if (d.substatus === 'by_rule' && d.value) return `Not a problem, by your rule: ${ruleSentence({ match: d.match, value: d.value })}`;
        if (row.actor !== 'owner') return 'Marked not a problem';
        if (d.substatus === 'until_condition') return `You marked it not a problem ${untilWords(d)}`;
        return SET_ASIDE_HOW[d.substatus] ? `You marked it not a problem ${SET_ASIDE_HOW[d.substatus]}` : 'You marked it not a problem';
      }
      if (row.from === 'ignored') {
        if (row.actor === 'owner') return 'You brought it back';
        if (d.reason === 'until_escalating') return 'Back from Not a problem: it got worse';
        if (d.reason === 'until_condition') return backFromCondition(d);
        return 'Back from Not a problem';
      }
      if (row.to === 'resolved') return d.verdict === 'stayed_fixed' ? `${VERDICT_WORDS.stayed_fixed} — no action needed` : ERROR_STATES.fixChecking;
      if (row.to === 'regressed') return `${VERDICT_WORDS.came_back} — ${whyOf('regressed')}`;
      // A move to Ongoing is a moment, not a state: the list's "seen in the last 7 days" (fix batch m3–4,
      // #6) may not have held when the sweep made it, so the row says why it moved.
      if (row.to === 'ongoing') return `Ongoing — ${row.from === 'escalating' ? 'back to its usual rate' : 'first seen more than 7 days ago'}`;
      if (row.to === 'escalating') return `${STATUSES.find((s) => s.key === row.to).word} — ${whyOf(row.to)}`;
      return STATUSES.find((s) => s.key === row.to)?.word ?? null;
    case 'owner':
      return OWNER_WORD[row.to] ? `You said: ${OWNER_WORD[row.to]}` : null;
    case 'merge':
      return row.to ? `Merged into ${refOf(row.to)}` : null;
    case 'unmerge':
      return row.from ? `Unmerged from ${refOf(row.from)}` : 'Unmerged';
    case 'fix_marker':
      return FIX_MARKER_LINE[row.to] ?? null;
    case 'owner_estimate':
      // `to` holds the model's answer even when it was discarded (Task 12): only an accepted answer moved anything.
      // CVL-846 S42: a shadow ask is never shown, whatever its outcome.
      if (d.shadow) return null;
      if (d.outcome === 'accepted') return OWNER_WORD[row.to] ? `Our estimate: ${OWNER_WORD[row.to]}` : null;
      if (d.outcome === 'discarded' || d.outcome === 'not_in_set') return "We couldn't estimate whose it is";
      return null;
    default:
      return null;
  }
}
