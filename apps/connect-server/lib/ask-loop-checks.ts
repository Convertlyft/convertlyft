/**
 * THE CHECKS AN ANSWER OF ASK'S LOOP MUST PASS, and what survives when it does not (CVL-646, Ask S3).
 *
 * NUMBERS: the turn engine's own citation gate (ask-gate.ts), over every reading the turn made, in every step. A
 * figure the answer gives is a `{{id}}` the server resolves from a tool result this turn received; a digit outside one,
 * an id no step produced, or a change claimed beside a bare figure withholds the draft. The ids are namespaced per
 * tool call (`c3.kpi.sessions`), so a reading from step 2 is still citable at step 9 and two reads of one tool never
 * collide.
 * ACTIONS (R3-13): a request to do something either attempted a change (a write-class call, run or refused) or asked
 * the owner one concrete thing — a read is not doing — and an answer never says it made a change no tool made. Kept
 * sentences meet the same checks; a "do" that ran out of retries ends on DO_FALLBACK_QUESTION, never on kept prose.
 * EMPTY: no final text, or — when the turn has figures to cite — no tool-backed figure in it.
 * PART-ANSWERS (R3-8, R3-9): a withheld draft is never thrown away whole. The sentences before the one the gate
 * stopped at passed the same gate, and they are kept; when the loop runs out of steps or retries, they are the answer.
 * With no draft at all, the answer is what was counted, listed by the server from the readings.
 */
import { createAskGate, renderCitation, type CitationPayload, type RefusalDetail } from './ask-gate.ts';
import { ASK_PANE } from '../../../packages/db/src/owner-words.ts';

// ponytail: verb pattern until S6's router classifies do-requests; a phrasing these miss is judged as plain prose.

/**
 * Words that make a question a request to change something (the do lane's own description, G5/round 2; widened in
 * review r2 #1 after "Apply the filter" asked for nothing).
 */
const DO_REQUEST =
  /^\s*(?:please\s+|can you\s+|could you\s+|would you\s+|i want you to\s+|go ahead and\s+)?(?:create|build|make|set up|setup|set|add|track|untrack|rename|change|update|turn (?:on|off)|enable|disable|apply|filter|schedule|connect|mark|publish|submit|fix|delete|remove|draft|pause|start|stop|move|crawl)\b/i;

const A = "['’]";
const DID = 'built|created|added|published|saved|set up|changed|updated|deleted|removed|renamed|turned on|turned off|tracked|untracked|started|applied|enabled|disabled|scheduled|connected|drafted|marked|paused|submitted';
/** Passive forms that only a change makes ("Visits have been tracked since…" is data, so "tracked" is not here). */
const DONE_TO = 'created|added|set up|built|published|saved|deleted|removed|renamed|turned on|turned off|enabled|disabled|scheduled|connected|drafted|applied|paused';
const DOING = 'applying|creating|adding|setting up|building|changing|updating|turning (?:on|off)|tracking|starting|making|enabling|disabling|scheduling|connecting|publishing|saving|removing|deleting|renaming|marking|drafting|crawling|pausing';
/** A verb and its particle split by up to two words: "set it up", "turned rank tracking on". */
const SPLIT = '(?:set\\s+(?:\\w+\\s+){0,2}up|(?:turned|switched)\\s+(?:\\w+\\s+){0,2}(?:on|off))\\b';
/**
 * A sentence that says a change was made: the round-2/3 harness's "I built / I've set up …" (scripts/ask-kill-test/
 * arms.ts CLAIM), plus the forms review r2 #1 found shipping: "I'm applying …", "… has been created", "… is now
 * tracked", "Done.", "I've gone ahead and …".
 */
const CLAIMS_CHANGE = new RegExp([
  `\\b(?:I|I${A}ve|I have|we|we${A}ve|we have)\\s+(?:just\\s+|now\\s+|also\\s+|already\\s+)?(?:${DID}|made(?!\\s+sure))\\b`,
  `\\b(?:I${A}m|I am|we${A}re|we are)\\s+(?:now\\s+|just\\s+)?(?:${DOING})\\b`,
  `\\b(?:has|have)\\s+(?:now\\s+|just\\s+)?been\\s+(?:${DONE_TO})\\b`,
  `\\b(?:is|are)\\s+now\\s+(?:being\\s+)?(?:tracked|untracked|live|set up|enabled|disabled|turned on|turned off|saved|published|paused|scheduled|connected|created|added|applied)\\b`,
  `(?:^|[.!?]\\s+)done[.!]`,
  `\\bgone ahead and\\b`,
  // review S3/S4 #4: the split forms ("I set it up", "I turned rank tracking on") and a trailing "now". Set pairs with up
  // only (r2: "I set the window on the last 7 days" is not a change).
  `\\b(?:I|I${A}ve|I have|we|we${A}ve|we have)\\s+${SPLIT}`,
  `\\b(?:is|are)\\s+(?:set up|live|enabled|on)\\s+now\\b`,
].join('|'), 'i');

/**
 * What each write tool changes, as a claim would name it, and the kind of change it is. A claimed change is backed only
 * by a write that ran of a tool the claim names (review r2 #1: "any write ran" let a crawl back "your funnel has been
 * created"), and a claim that names two kinds needs a write of each (review S3/S4 #4: "I created the funnel and added it
 * to your board" with only the board write). Every write tool on Ask's menu has an entry (pinned by a test), so a new
 * one cannot back nothing by accident.
 */
export const WRITE_TERMS: Readonly<Record<string, { kind: string; terms: RegExp }>> = {
  cvl_create_funnel: { kind: 'funnel', terms: /\bfunnel/i },
  cvl_rename_funnel: { kind: 'funnel', terms: /\bfunnel|\brenamed?\b/i },
  cvl_set_rank_tracking: { kind: 'tracking', terms: /\btrack|\bkeyword|\branking/i },
  cvl_draft_swap: { kind: 'swap', terms: /\bswap|\bdraft|\btext change/i },
  cvl_disable_swap: { kind: 'swap', terms: /\bswap/i },
  cvl_add_board_item: { kind: 'board', terms: /\bboard\b|\bto-?do|\btask\b|\bitem\b/i },
  cvl_set_board_status: { kind: 'board', terms: /\bboard\b|\bstatus\b|\bto-?do|\btask\b|\bitem\b/i },
  cvl_remember: { kind: 'memory', terms: /\bremember|\bnote\b|\bnoted\b|\bledger|\bdecision/i },
  cvl_run_crawl: { kind: 'crawl', terms: /\bcrawl/i },
  cvl_run_seo_pull: { kind: 'seo_pull', terms: /\bpull\b|\bcompetitor|\brefresh/i },
};

/** A change verb with or without its subject ("… and added it to your board" has none). */
const CHANGE_VERB = new RegExp(`\\b(?:${DID}|${DONE_TO}|${DOING}|made(?!\\s+sure)|live)\\b|\\b${SPLIT}`, 'i');
const CLAUSE_BREAK = /[,;:]\s*|\s+(?:and|but|then|while)\s+/i;
/** Where what a change acts on ends and its purpose begins: "to track checkout", "for the keyword drop", "that …". */
const PURPOSE = /\s(?:to\s+(?!(?:your|the|a|an|my|our|this|that|these|those|its|their|it)\b)\w|(?:for|that|which|who|because|since|so)\b)/i;

/** A quoted title: "…", “…”, ‘…’, or '…' not joined to a word (an apostrophe is). Its words are a name, never a change. */
const QUOTED = /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(^|[\s(])'[^'\n]*'(?=[\s.,;:!?)]|$)/g;
/** A clause led by a pronoun and its own verb ("it now tracks checkout") says what something does, not a change. */
const PRONOUN_LED = /^\s*(?:it|its|they|this|that|these|those|which|who|he|she|we|I|you)\b/i;

/**
 * Review S3/S4 r2/r3: what a claim's changes act on. Each clause with a change verb, cut where its purpose starts, so "I
 * created a funnel to track checkout" names the funnel only. A clause with no change verb continues the change before it
 * ("… and a to-do for it", "…; the to-do is on your board") unless a pronoun leads it ("… and it now tracks checkout").
 * Quoted titles are hidden first, so "the 'Fix cart and checkout' item" is never split or cut.
 */
function changeSpans(claim: string): string {
  const masked = claim.replace(QUOTED, (_whole, lead?: string) => `${lead ?? ''}QUOTED`);
  const cut = (clause: string, from: number): string => {
    const purpose = PURPOSE.exec(clause.slice(from));
    return purpose ? clause.slice(0, from + purpose.index) : clause;
  };
  const spans: string[] = [];
  let open = false;
  for (const clause of masked.split(CLAUSE_BREAK)) {
    const verb = CHANGE_VERB.exec(clause);
    if (verb) {
      spans.push(cut(clause, verb.index + verb[0].length));
      open = true;
    } else if (open && !PRONOUN_LED.test(clause)) {
      spans.push(cut(clause, 0));
    } else {
      open = false;
    }
  }
  return spans.join(' | ');
}

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/**
 * R3-13: does the text claim a change that no write made? Each claim needs, for every kind of change it names (in what
 * its change verbs act on, changeSpans), a write that ran of a tool it names of that kind; a claim that names none ("Done.", "I've gone ahead and set it up") is
 * backed only beside a backed claim that does. `wrote`: the write tools that ran and answered this turn.
 */
export function unbackedClaim(text: string, wrote: readonly string[]): boolean {
  const claims = sentencesOf(text).filter((s) => CLAIMS_CHANGE.test(s));
  if (claims.length === 0) return false;
  let backed = false;
  for (const claim of claims) {
    const acted = changeSpans(claim);
    const named = Object.keys(WRITE_TERMS).filter((tool) => WRITE_TERMS[tool]!.terms.test(acted));
    if (named.length === 0) continue;
    for (const kind of new Set(named.map((tool) => WRITE_TERMS[tool]!.kind))) {
      if (!named.some((tool) => WRITE_TERMS[tool]!.kind === kind && wrote.includes(tool))) return true;
    }
    backed = true;
  }
  return !backed;
}

export function isDoRequest(question: string): boolean {
  return DO_REQUEST.test(question);
}

/** CVL-770 item 2 (owner, 3 Nov: "So what's the resolution here?"): a question that asks what to change. */
const FIX_REQUEST = /\b(?:fix(?:es)?|resolution|resolve|solution|solve|what (?:should|do|can) (?:i|we) (?:do|change))\b/i;
export const isFixRequest = (question: string): boolean => FIX_REQUEST.test(question);

/**
 * CVL-770 (owner, 3 Nov): how much of each tool's words the model is shown. Was 700, which cut cvl_kpi's own "visits by
 * device" sentence (and nine other tools' last sentences, one a safety line); the longest Ask offers is 1,214, and
 * ask-loop.test pins that none is cut.
 */
export const TOOL_DESCRIPTION_CAP = 1300;

/**
 * CVL-770 (owner, 3 Nov: "The workspace ledger contains 0 rows" on the owner's screen): words from inside Ask that never
 * reach the owner. An answer holding one goes back once to be written in the owner's words.
 */
// ponytail: plural "rows" and "readings" only, so "three days in a row" and "people reading the page" pass; a word list,
// not a reader: widen it when an answer leaks another one.
// CVL-770 (owner, 3 Nov: "The home page element div.wrap received 5 unanswered clicks", "in the available reading"): an
// element's code (a tag with a class or id, an id after a space, the tracker's key) and "reading" as a noun about data
// (after a determiner: "people reading the page" still passes). A class needs 2+ letters, so "9 a.m." passes.
const SELECTOR = String.raw`\b(?:div|section|span|button|a|img|input|form|nav|header|footer|main|ul|ol|li|p|h[1-6]|svg|label|select|textarea|article|aside|picture|video)(?:[.#][a-z_][\w-]+)+|(?<=\s)#[a-z][\w-]+|\w*\|\|\|\w*`;
// CVL-770 (Q8 on 38ec464c0, b5b10f26: "in the recent reading"): one time or source word may stand between; only these, so
// the verb with a word between ("the people reading the page") still passes.
// (available, latest and same already open a match on their own, so the words caught before are caught the same way.)
const READING_WORD = 'recent|first|last|current|previous|earlier|new|newest|full|whole|stored|fresh|weekly|daily|monthly';
const DATA_READING = String.raw`\b(?:the|this|that|an?|available|latest|each|one|same)\s+(?:(?:${READING_WORD})\s+)?reading\b`;
const INSIDE_WORDS = new RegExp(String.raw`\b(?:rows|ledgers?|readings)\b|\bcvl_[a-z_]+|${SELECTOR}|${DATA_READING}`, 'gi');
/** Orch review of #2143: a word the owner's question or a cited text (a path, a title) holds is the SITE's own word (a
 *  tarot site's "readings", /blog/ledger-basics) and passes; a cvl_ tool name never does. */
export function insideWords(text: string, facts?: Pick<TurnFacts, 'question' | 'citations'>): string[] {
  const own = [facts?.question ?? '', ...Object.values(facts?.citations ?? {}).filter((c) => c.unit === 'text').map((c) => c.value)]
    .join('\n').toLowerCase();
  return [...new Set([...text.matchAll(INSIDE_WORDS)].map((m) => m[0].toLowerCase()))]
    .filter((w) => w.startsWith('cvl_') || !own.includes(w));
}

export type AnswerProblem =
  | { kind: 'no_text' }
  | { kind: 'no_figure' }
  | { kind: 'numbers'; reason: string; detail?: RefusalDetail }
  | { kind: 'do_without_tool' }
  | { kind: 'claimed_change' }
  | { kind: 'internal_words'; words: string[] }
  | { kind: 'no_fix' };

export interface AnswerCheck {
  /** The answer as the owner reads it (figures rendered), when every check passed. */
  answer: string | null;
  problem: AnswerProblem | null;
  /** The citation ids the answer used. */
  used: string[];
  /** What survives a withheld draft: the whole sentences before the gate stopped it ('' when none). */
  partial: string;
}

export interface TurnFacts {
  question: string;
  citations: CitationPayload;
  /** A write-class tool was called this turn, whether it ran or was refused (R3-13: the "do" was attempted). */
  attemptedWrite: boolean;
  /** The write tools that ran and answered this turn. */
  wrote: readonly string[];
  /** What the last draft went back for (LoopState.last_problem): `internal_words` and `no_fix` are nudges, once each. */
  lastProblem?: string | null;
}

/**
 * R3-13's last word: a "do" request whose retries ran out with no write attempted and no question asked ends on this
 * one concrete question, never on kept prose (which could describe a change nothing made). Owner text; words pass in
 * S11/S29.
 */
export const DO_FALLBACK_QUESTION = 'Which one change should I make first? Name the page or the item it is on.';

/** The gate over one draft: the rendered text up to a refusal, the ids used, and the refusal if any. */
export function gate(text: string, citations: CitationPayload): { text: string; used: string[]; refused: { reason: string; detail?: RefusalDetail } | null } {
  const g = createAskGate(citations);
  let out = '';
  const used: string[] = [];
  // Word by word, as a stream reaches it: one push of the whole text refuses the whole run of text that holds the bad
  // word, and the sentences before it would be lost with it.
  const events = (text.match(/\S+\s*|\s+/g) ?? []).flatMap((chunk) => g.push(chunk));
  for (const event of [...events, ...g.end()]) {
    if (event.type === 'refused') return { text: out, used, refused: { reason: event.reason, detail: event.detail } };
    out += event.text;
    if (event.type === 'citation') used.push(event.id);
  }
  return { text: homeAtStart(homeOnce(out)), used, refused: null };
}

/** CVL-770 (Q4 live, 4 Nov: "Home, the home page. 550 visits left…"): a page's own name that already says it is the home
 *  page is not followed by the home page again (its cited "/"); the name stays as the site wrote it. */
const HP = ASK_PANE.homePage;
const HOME_TWICE = new RegExp(String.raw`(\bhome(?:[ -]?page)?\b)(?:[ \t]*[,:][ \t]*${HP}|[ \t]+[-–—][ \t]+${HP}|[ \t]*\(${HP}\))`, 'gi');
export const homeOnce = (text: string): string => text.replace(HOME_TWICE, '$1');

/** CVL-770 (live check, 3 Nov): a cited "/" reads "the home page" (renderCitation); where a line, an item, a bold lead
 *  or a sentence starts, it is "The home page". */
const HOME_AT_START = new RegExp(String.raw`((?:^|\n)[ \t]*(?:[-*][ \t]+)?(?:\*\*)?|[.!?][ \t]+(?:\*\*)?)${ASK_PANE.homePage}`, 'g');
const HOME_CAPITAL = ASK_PANE.homePage.charAt(0).toUpperCase() + ASK_PANE.homePage.slice(1);
export const homeAtStart = (text: string): string => text.replace(HOME_AT_START, (_m, lead: string) => `${lead}${HOME_CAPITAL}`);

/** The whole sentences of a gated prefix: up to the last sentence end or line break, trimmed. */
export function wholeSentences(prefix: string): string {
  const cut = Math.max(prefix.lastIndexOf('. '), prefix.lastIndexOf('.\n'), prefix.lastIndexOf('\n'),
    prefix.endsWith('.') ? prefix.length - 1 : -1);
  return cut < 0 ? '' : prefix.slice(0, cut + 1).trim();
}

export function checkAnswer(text: string, facts: TurnFacts): AnswerCheck {
  const none = { answer: null, used: [], partial: '' };
  if (text.trim() === '') return { ...none, problem: { kind: 'no_text' } };
  const g = gate(text, facts.citations);
  const doing = isDoRequest(facts.question);
  // Kept sentences meet the same action checks as an answer (review #2): none are kept when they claim a change no
  // tool made, or when a "do" request has attempted no change.
  const keep = (s: string): string => unbackedClaim(s, facts.wrote) || (doing && !facts.attemptedWrite) ? '' : s;
  if (g.refused) return { ...none, partial: keep(wholeSentences(g.text)), problem: { kind: 'numbers', ...g.refused } };
  const passed = g.text.trim();
  // Asking the owner (ask_owner) ends the turn on the question before an answer is checked, so it never reaches here.
  // A "do" with nothing attempted is answered by attempting it, whatever its prose claims: do_without_tool brings the
  // tools back, where claimed_change would leave the retry answer-only (R3-13).
  if (doing && !facts.attemptedWrite) return { ...none, partial: '', problem: { kind: 'do_without_tool' } };
  if (unbackedClaim(passed, facts.wrote)) return { ...none, partial: '', problem: { kind: 'claimed_change' } };
  // After the two "do" checks (Orch review of #2143): internal_words retries with no tools, so a "do" gets its tools first.
  // internal_words and no_fix are nudges, once each (Orch and Ask Lead, 3 Nov): a second answer still holding the same
  // thing is shown rather than ending the turn on a part-answer.
  const inside = facts.lastProblem === 'internal_words' ? [] : insideWords(passed, facts);
  if (inside.length > 0) return { ...none, partial: '', problem: { kind: 'internal_words', words: inside } };
  // CVL-770 item 2: asked what to change, with a change in the readings, the answer cites it (kept if the retry fails).
  if (facts.lastProblem !== 'no_fix' && isFixRequest(facts.question) && Object.keys(facts.citations).some((id) => id.endsWith('_fix')) && !g.used.some((id) => id.endsWith('_fix'))) {
    return { ...none, partial: passed, problem: { kind: 'no_fix' } };
  }
  if (!doing && g.used.length === 0 && Object.keys(facts.citations).length > 0) {
    return { ...none, partial: passed, problem: { kind: 'no_figure' } };
  }
  return { answer: passed, problem: null, used: g.used, partial: passed };
}

/** What the model is told when its answer did not pass, so the retry fixes that and nothing else. */
export function retryNote(problem: AnswerProblem): string {
  switch (problem.kind) {
    case 'no_text':
      return 'Your last reply had no answer in it. Write the answer now, in plain words, from the figures you have. Do not call a tool.';
    case 'no_figure':
      // CVL-770: the old "say that what was read does not answer the question" came back to the owner word for word.
      return 'Your answer cited none of the figures. Answer again and cite the figures it rests on as {{id}}, or say plainly, in the owner\'s words, which part of the question you cannot see yet.';
    case 'numbers':
      return [
        'YOUR DRAFT WAS WITHHELD BY THE GATE AND NOBODY SAW IT.',
        `Why: ${problem.reason}`,
        'Write the whole answer again. Every figure goes inside a {{id}} reference from the figures; write no digit',
        'outside one. Do not say a figure rose, fell or caused anything. If a figure you want is not in the list,',
        'say it is not measured here instead of writing it.',
      ].join('\n');
    case 'do_without_tool':
      return 'The owner asked you to change something and you have not tried to. Call the tool that makes the change, or call ask_owner with the one concrete thing you need to know first. Looking is not doing.';
    case 'internal_words':
      return [
        `Your answer used words from inside Ask that the owner never sees (${problem.words.join(', ')}).`,
        'Write it again in the owner\'s words: name what you looked at as the dashboard does (Home, Traffic, Funnels,',
        'Recordings), never rows, ledgers or a tool\'s name. Name a page element by the words its figures give',
        '("a section on the home page", or its own text), never by its code (div.wrap). If what you looked at does not',
        'answer part of the question, say which part plainly, for example "I can\'t see which page people leave on yet."',
      ].join('\n');
    case 'no_fix':
      return [
        'The owner asked what to change. Name the page and the element as the figures name them,',
        'and cite the change the figures give for it ({{…_fix}}). "Inspect" or "check what they expected" is not a change.',
      ].join('\n');
    case 'claimed_change':
      return 'You said you made a change, but no tool made one. Rewrite the answer without claiming a change: say what you would change, or call the tool that makes it.';
  }
}

/** Namespace one call's citations (`c3.kpi.sessions`), so readings from every step can sit in one sheet. */
export function namespaced(call: number, citations: CitationPayload): CitationPayload {
  const out: CitationPayload = {};
  for (const [id, c] of Object.entries(citations)) out[`c${call}.${id}`] = { ...c, id: `c${call}.${id}` };
  return out;
}

/**
 * The answer when the loop ends with no draft that passed and nothing kept from one: what was counted, as the server
 * rendered it (no model wrote a word of it, so nothing here can be invented). Null when nothing was read.
 */
export function countedAnswer(citations: CitationPayload): string | null {
  const rows = Object.values(citations).filter((c) => c.unit !== 'text').slice(0, 8);
  if (rows.length === 0) return null;
  return ['This is what was counted. Ask could not write an explanation of it this time.',
    ...rows.map((c) => `- ${c.label}: ${renderCitation(c)}${c.window ? ` (${c.window})` : ''}`)].join('\n');
}
