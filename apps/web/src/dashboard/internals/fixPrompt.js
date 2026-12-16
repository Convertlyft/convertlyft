// A copy-paste brief for a coding agent, built from ONE insight row.
//
// No model is called and nothing is charged: every sentence below is either a
// fixed string or a value the engine already wrote to the `insights` row. That
// is what lets the card promise "no AI ran" — and it is why this module has to
// stay deterministic. Same row in, same string out, forever; a timestamp or a
// counter in here would quietly make that promise false.
//
// Two rules shape the content:
//   1. PROVENANCE TRAVELS WITH THE CLAIM. The evidence class, the claim class
//      and what the lane could see go in the same brief as the number, because
//      an agent handed a bare number will treat a modelled one as measured.
//   2. SAY THE LIMIT IN THE SAME BREATH. The row genuinely does not carry a CSS
//      selector, a full URL or a threshold. Those are stated as unknowns rather
//      than filled in, because a plausible invented selector is worse than none.
//
// SHAPE. Next.js 16.3's "Copy prompt" leads with the fix that was CHOSEN and
// follows it with numbered steps of which several are verification. That is the
// shape here: the engine already picked a remedy (`fix`), so the brief opens
// with it rather than describing a symptom and leaving the agent to choose. A
// finding with no `fix` says so, and asks for a diagnosis first.
//
// ORIENTATION. The one thing every published guide asks for that this brief did
// not carry: REPOSITORY GROUNDING. Nothing in an `insights` row names a
// codebase, a framework or a domain, so an agent handed this brief had to guess
// which repository it was pointed at — silently, and before it had read a line.
// Anthropic's Claude Code best practices call the remedy "provide specific
// context in your prompts", of which "point to sources" is the half that
// applies here; GitHub asks a task to carry "directions about which files need
// to be changed" and puts the stack in repository custom instructions /
// AGENTS.md; Aider calls its version a "repo map"; Agentless calls the phase
// LOCALIZATION. This module cannot supply any of it — it would be inventing —
// so ORIENTATION says the gap out loud and names the files IN THE REPOSITORY
// that do carry the answer. It sits above THE FIX TO MAKE because Anthropic's
// prompting guidance puts context above the instruction, and below the opening
// frame because nothing may displace the line that stops a modelled number
// being read as a measured one. It does not displace the fix either: the law
// above is that the brief must not lead with the SYMPTOM, and orientation is
// not the symptom.
//
// NOT TAKEN, deliberately: the vendors' "definition of done" is a command the
// agent runs NOW, while HOW THIS WILL BE CHECKED is a metric Convertlyft
// re-reads LATER. They are two different promises and merging them would let a
// green build read as a verified outcome. The numbered steps already carry the
// runnable half.
//
// WHY THIS FINDING IS HERE AT ALL. The owner's second question was whether any
// of this is filtered for false positives. It is, in four places, and the brief
// used to say none of them — so an agent could not tell a four-times-filtered
// finding from a raw alert. The four are: this module refusing outright when
// the lane refused every row (below); stage 2 `qualify` in engine.ts, which
// runs a claim guard, an impossible-rate check and this site's own confidence
// floor; `runEngine` muting a rule the owner keeps dismissing; and `runEngine`
// isolating a rule that throws so it costs only its own findings. The muting
// figures are quoted from the learning stage's SQL and pinned against it by
// tests/fixPrompt-orientation.test.ts, because a stale figure in a brief is an
// invented number.
//
// BUDGETS. Borrowed from Sentry's "Copy as Markdown" rather than invented, and
// every one of them ANNOUNCES itself when it bites — silently dropping the tail
// of an evidence table is how a brief starts lying by omission.
//
// FAILING CLOSED. A row with nothing to name the problem, or one whose lane
// refused every reading it had, produces NO prompt at all. Copilot Autofix
// refuses rather than emitting a prompt built on a partial picture, and this
// repo already refuses in the same places (`refusalGuard`, lane_state
// 'refused'). Handing over a brief with no problem in it invites the agent to
// invent one.
//
// Pure — no JSX, no fetch. Seam-tested in tests/fixPrompt.test.ts.

/** The owner-facing promise on the card. Lives here so the wording and the
 *  mechanism that makes it true cannot drift apart. */
export const FIX_PROMPT_NOTE = 'Written here from this finding’s own numbers. No AI ran.';

/** How to introduce the thing the finding is about, per `subject_kind`. */
const SUBJECT_LABEL = {
  site: 'Site',
  page: 'Page path',
  channel: 'Channel',
  element: 'Element on page',
  form: 'Form on page',
  funnel: 'Funnel',
  error: 'Error',
  install: 'Install',
};

import { EVIDENCE_WORDS as SHARED_EVIDENCE_WORDS } from './evidence';
/** A count in full with the en-US separator, every stored decimal kept; text as given. */
export function evidenceValue(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
  if (n !== null && Number.isFinite(n)) return n.toLocaleString('en-US', { maximumFractionDigits: 15 });
  return v == null ? '' : String(v);
}

/** Subject kinds that have a page and a DOM behind them. Only these get the
 *  selector and full-URL caveats — on a channel finding they are noise. */
const DOM_KINDS = new Set(['page', 'element', 'form', 'funnel']);

/** `evidence_class`, said in words an agent can act on. */
const EVIDENCE_WORDS = {
  // The closed three come from `evidence.js`. This copy said `indexed` meant
  // "read from what the search index reports" — wrong for a crawl fact, and
  // this file hands the wording to a model that writes it into a fix.
  ...SHARED_EVIDENCE_WORDS,
  'platform-reported': 'reported by the ad or search platform, not counted by us',
  'DDA-modelled': 'data-driven attribution, which is modelled and not counted',
  'GA4-imported': 'imported from GA4, which applies its own sampling and modelling',
};

/** For the test that pins all three copies to one definition. */
export const evidenceWordsForTest = EVIDENCE_WORDS;

/** `claim_class` (search lane). R and E may be worded as ranking or eligibility;
 *  C and H may not — that is enforced in the engine, and repeated here so the
 *  agent does not undo it in its write-up. */
const CLAIM_WORDS = {
  R: 'a confirmed ranking signal',
  E: 'eligibility, which unlocks an appearance with no rank effect of its own',
  C: 'comprehension, and it may not be worded as a ranking lever',
  H: 'hygiene, and it may not be worded as a ranking lever',
};

/** `lane_state`, and what each one forbids. */
const LANE_STATE_WORDS = {
  ok: 'The lane measured cleanly.',
  broken:
    'The instrument behind this number is on the known-broken register. Report it as broken — ' +
    'do not optimise around a reading you cannot trust.',
  below_floor:
    'Every surviving row is under the sample floor. Direction only — the size is not proven.',
  absent: 'The lane could not measure this at all. Treat the absence as missing data, not as a clean result.',
  refused: 'Every row was refused by a quality gate, so there is no reading to act on.',
};

/** Sentry's own limits (maxFrames 16, MAX_SINGLE_BREADCRUMB_CHARS 500,
 *  MAX_REQUEST_CHARS 2000), reused so the numbers are somebody's measured
 *  experience rather than this file's taste. */
const MAX_EVIDENCE_ROWS = 16;
const MAX_VALUE_CHARS = 500;
const MAX_TEXT_CHARS = 2000;

/** The learning stage's muting rule, in figures — `store.ts`'s
 *  `muted = (s.fired >= 8 and s.ignored / greatest(s.fired, 1) >= 0.8)`.
 *  Quoted here so the brief can state the filter it passed; pinned against
 *  that SQL by tests/fixPrompt-orientation.test.ts so a change on one side
 *  cannot leave a stale number on the other. */
const MUTE_AFTER_FIRINGS = 8;
const MUTE_IGNORED_SHARE = 0.8;

/** Repository grounding. Nothing in an `insights` row names a codebase, so
 *  this states the gap and points at the files that close it, rather than
 *  guessing a stack. See the header for where each part comes from. */
const ORIENTATION = [
  'ORIENTATION',
  'This brief was written by Convertlyft, which watches a live website from the outside.',
  'It does not know your repository, your framework or your build — nothing below was read',
  'out of your code. Ground yourself before you edit anything:',
  '- Read the repository’s own instructions for coding agents first: AGENTS.md, CLAUDE.md,',
  '  .github/copilot-instructions.md or the README, whichever exist. Those, not this brief,',
  '  are the authority on the stack, the layout and the commands.',
  '- Locate the code yourself. Search the repository for the subject named under WHERE below;',
  '  the live site’s name for a thing and the code’s name for it are often different.',
  '- If the repository you are in does not serve the website this finding is about, then',
  '  stop and say so rather than editing the nearest thing that looks similar.',
];

/** The four filters a finding passed before it reached this brief. All four
 *  are real and each one is somewhere else in the codebase; the header names
 *  where. Said out loud because an agent cannot otherwise tell a
 *  four-times-filtered finding from a raw alert. */
const SURVIVED = [
  'WHY THIS FINDING IS HERE AT ALL',
  'Four filters stand between a reading and this brief, so this is not an alert that fired on one',
  'odd number:',
  '- A finding whose lane refused every reading it had produces no brief at all — this button',
  '  returns nothing rather than a brief built on a gap.',
  '- Every candidate had to clear a claim-wording guard, a check for rates that are arithmetically',
  '  impossible, and this site’s own confidence floor, before it was ranked.',
  `- A rule the owner keeps dismissing is muted: once it has fired ${MUTE_AFTER_FIRINGS} times and the share`,
  `  dismissed reaches ${MUTE_IGNORED_SHARE}, it stops firing at all.`,
  '- A rule that threw an error cost only its own findings. Nothing else in the run was dropped to',
  '  hide it.',
];

const CUT = (n) => ` … (cut short at ${n} characters — open the finding in Convertlyft for the rest)`;

/** Trim to a budget, and SAY SO when it bites. */
function budgeted(text, max) {
  const str = String(text);
  return str.length <= max ? str : str.slice(0, max) + CUT(max);
}

const has = (v) => v !== null && v !== undefined && v !== '';
/** Numbers are printed exactly as stored — no rounding, no percentages. A value
 *  we re-derived is a value we would then have to defend. */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : has(v) ? String(v) : null);
/** A COUNT is different: a copied brief is an export, so it carries the en-US
 * [removed when published: a note that named a real site or a private business detail]
 *  decimal is kept; text stays as given. Rate and confidence stay num(): they
 *  are labelled as stored values. */
const count = (v) => (num(v) === null ? null : evidenceValue(v));

export function buildFixPrompt(item) {
  const it = item ?? {};
  const title = typeof it.title === 'string' ? it.title.trim() : '';
  const body = typeof it.body === 'string' ? it.body.trim() : '';
  // FAIL CLOSED. Nothing to name the problem with, or a lane that refused every
  // row it had — either way there is no honest brief to write, and a prompt
  // built on the gap would be worse than no button.
  if (!title && !body) return null;
  if (it.laneState === 'refused') return null;

  const L = [];
  const push = (line) => L.push(line);
  const blank = () => {
    if (L.length && L[L.length - 1] !== '') L.push('');
  };

  // THE OPENING SENTENCE IS THE LOUDEST ONE, and it used to say "measured" over
  // a body that went on to say "estimated by a model, not counted". An agent
  // handed a bare number treats a modelled one as measured — which is this
  // module's own stated reason for carrying the evidence class at all — so the
  // frame has to match the row rather than flatter it.
  if (it.laneState === 'broken') {
    push('You are looking at a problem Convertlyft cannot currently measure reliably.');
    push(
      'The instrument behind these numbers is on the known-broken register. Fix the instrument ' +
        'first. Do not optimise against the readings below and do not quote them as findings.',
    );
  } else if (has(it.evidenceClass) && it.evidenceClass !== 'measured') {
    push('You are fixing one problem a website’s data points to.');
    push(
      `The numbers below are ${EVIDENCE_WORDS[it.evidenceClass] ?? 'not counted directly'}. ` +
        'Treat them as such, and do not assume anything this brief does not state.',
    );
  } else {
    push('You are fixing one measured problem on a website.');
    push('Everything below was measured by Convertlyft. Do not assume anything it does not state.');
  }
  blank();

  // Context above the instruction, below the frame. See the header.
  ORIENTATION.forEach(push);
  blank();

  if (has(it.fix)) {
    push('THE FIX TO MAKE');
    push(budgeted(it.fix, MAX_TEXT_CHARS));
  } else {
    push('NO FIX CHOSEN');
    push(
      'Convertlyft has not chosen a fix for this one. Diagnose it from the evidence below and say ' +
        'what you think the cause is before you change anything.',
    );
  }
  blank();

  push('PROBLEM');
  if (title) push(budgeted(title, MAX_TEXT_CHARS));
  if (body) push(budgeted(body, MAX_TEXT_CHARS));
  if (it.status === 'regressed') push('This was fixed before and has come back.');
  if (typeof it.weeksOpen === 'number' && it.weeksOpen > 0) {
    push(`It has been open ${it.weeksOpen} week${it.weeksOpen === 1 ? '' : 's'}.`);
  }
  blank();

  // ---- Where -------------------------------------------------------------
  const subjectLabel = SUBJECT_LABEL[it.subjectKind] ?? 'Subject';
  const isDom = DOM_KINDS.has(it.subjectKind);
  if (has(it.subject) || has(it.surface)) {
    push('WHERE');
    if (has(it.subject)) push(`${subjectLabel}: ${it.subject}`);
    if (has(it.surface)) push(`Found on the ${it.surface} page of the dashboard.`);
    blank();
  }

  // ---- The numbers -------------------------------------------------------
  const measured = [];
  if (has(it.metricName) && has(num(it.metricValue))) {
    measured.push(`Measured: ${it.metricName} = ${count(it.metricValue)}`);
  } else if (has(num(it.metricValue))) {
    measured.push(`Measured: ${count(it.metricValue)}`);
  }
  if (has(num(it.denominator))) measured.push(`Out of: ${count(it.denominator)}`);
  if (has(num(it.rate))) measured.push(`Rate, as stored: ${num(it.rate)}`);
  if (has(num(it.confidence))) {
    measured.push(`Confidence, as a Wilson lower bound: ${num(it.confidence)}`);
  }
  // Zero is not a finding of zero here — it is the engine having no impact
  // figure for this row, and printing "0" would invent a claim.
  if (typeof it.impactSessions === 'number' && it.impactSessions > 0) {
    measured.push(`People affected: ${count(it.impactSessions)} ${it.impactNote ?? 'sessions'}`);
  }
  const evidence = Array.isArray(it.evidence) ? it.evidence : [];
  // A row with no name, or a value that will not print, is still a row this
  // brief is not showing. Counting only the OVERFLOW meant those vanished in
  // silence — five rows in, two printed, nothing said — which is the exact
  // failure the budgets above exist to prevent. The count is against the
  // evidence the row arrived with, not against what survived the filter.
  const printable = evidence.filter((r) => r && has(r.name) && has(num(r.value)));
  const kept = printable.slice(0, MAX_EVIDENCE_ROWS);
  const dropped = evidence.length - kept.length;
  if (measured.length || kept.length) {
    push('WHAT WAS MEASURED');
    measured.forEach(push);
    if (kept.length) {
      push('Evidence:');
      kept.forEach((r) => push(`  - ${r.name}: ${budgeted(count(r.value), MAX_VALUE_CHARS)}`));
      // The truncation is stated, never silent. An agent that cannot see the
      // rest must at least know that there is a rest.
      if (dropped > 0) {
        push(
          `  (${dropped} more evidence row${dropped === 1 ? ' is' : 's are'} not shown here — ` +
            'open the finding in Convertlyft to see them.)',
        );
      }
    }
    blank();
  }

  // ---- Provenance --------------------------------------------------------
  const prov = [];
  if (has(it.evidenceClass)) {
    const words = EVIDENCE_WORDS[it.evidenceClass];
    prov.push(`Evidence class: ${it.evidenceClass}${words ? ` — ${words}` : ''}`);
  }
  if (has(it.claimClass)) {
    const words = CLAIM_WORDS[it.claimClass];
    prov.push(`Claim class: ${it.claimClass}${words ? ` — ${words}` : ''}`);
  }
  if (has(it.lane)) prov.push(`Lane: ${it.lane}`);
  if (has(LANE_STATE_WORDS[it.laneState])) prov.push(LANE_STATE_WORDS[it.laneState]);
  if (it.belowFloor === true && it.laneState !== 'below_floor') {
    prov.push(LANE_STATE_WORDS.below_floor);
  }
  if (prov.length) {
    push('HOW THIS NUMBER WAS COME BY');
    prov.forEach(push);
    blank();
  }

  // Unconditional, because the filters ran on every candidate whatever the row
  // ended up carrying. A brief that stated this only on well-populated rows
  // would be silent about the pipeline exactly where the reader has least else
  // to go on.
  SURVIVED.forEach(push);
  blank();

  // docs/DESIGN.md D10/§3.2 removes the re-check promise from every surface,
  // and it is lifted only for the Errors room (errors-room spec §7.3-7.5,
  // Q4/Q5). So only an error-sourced row gets this section, and even that one
  // names no date: the evidence rule instead, same wording the room uses. A
  // row that is not an error used to print "On <date>, Convertlyft re-reads
  // <metric>…" here (audit 2026-09-30, What to do), a promise for a check that
  // this brief has no business making.
  if (it.subjectKind === 'error' && has(it.predictedMetric) && has(it.verifyAfter)) {
    push('HOW THIS WILL BE CHECKED');
    push(
      'Convertlyft does not name a check-by date for this. Once the pages it hit would have logged ' +
        'at least 3 more events at the old rate and none appeared, it is marked stayed fixed — under ' +
        'a 5% chance of that by luck (Poisson, e^-3 ≈ 0.0498). Before that threshold this reads ' +
        '"Quiet since the fix; not enough page loads yet to call it."',
    );
    blank();
  }

  // ---- Constraints -------------------------------------------------------
  push('CONSTRAINTS');
  if (has(it.refusalGuard)) push(`Do not conclude: ${it.refusalGuard}`);
  push('Do not report a number this brief does not contain.');
  push('If you cannot verify something from the code, say so instead of assuming it.');
  blank();

  push('WHAT THIS BRIEF DOES NOT KNOW');
  if (isDom) {
    push('- There is no CSS selector or element id on this finding. Find the element in the source yourself; do not invent one.');
    push('- The subject above is a path on the site, not a full URL. This brief does not carry the domain.');
  }
  push('- No threshold travels with the finding, so this brief cannot tell you what number would clear it.');
  blank();

  push('WHAT TO DO');
  push('1. Find the code behind the subject named above.');
  push('2. Confirm the problem is really there before you change anything.');
  push(
    has(it.fix)
      ? '3. Make the smallest change that delivers the fix named at the top.'
      : '3. Make the smallest change that addresses the cause you diagnosed.',
  );
  push('4. VERIFY: the project still builds and the existing tests still pass.');
  push('5. VERIFY: the specific behaviour named above actually changed.');
  push('6. VERIFY: nothing else on that page changed as a side effect.');
  push('7. Reply with what you changed, and with anything you could not verify.');

  return L.join('\n');
}

/**
 * Copy `text`, preferring the async clipboard and falling back to the legacy
 * command. Both paths are injectable so both can be tested without a DOM.
 * Answers a boolean rather than throwing — the card has to be able to say
 * "we could not copy it" instead of dying.
 */
export async function copyText(text, deps = {}) {
  const clipboard =
    deps.clipboard !== undefined
      ? deps.clipboard
      : typeof navigator !== 'undefined'
        ? navigator.clipboard
        : null;
  const exec = deps.exec ?? legacyCopy;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Permission refused, or a non-secure origin. Fall through.
    }
  }
  try {
    return exec(text) === true;
  } catch {
    return false;
  }
}

/** http://, older browsers, and iframes without clipboard permission. */
function legacyCopy(text) {
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  return ok === true;
}
