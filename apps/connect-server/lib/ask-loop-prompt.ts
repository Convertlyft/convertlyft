/**
 * The Ask loop's system prompt for one step: the narration spine, the skills the server loaded on step one (and, on the
 * hard lane, the quote-only rule under them), then the loop's rules. Split out of ask-loop.ts, which re-exports all of
 * it, so that file stays under ask-routes' 500-line limit.
 */
import { ASK_SPINE } from './ask-copy.ts';
import { skillSections } from './ask-skills.ts';
import type { LoopState } from './ask-loop.ts';
import type { ChatTool } from './ask-chat.ts';
import { zoneLabel as zoneWords } from '../../../packages/db/src/workspace-timezone.ts';

/** The one tool that is not a site tool: asking the owner one concrete thing (R3-13). */
export const ASK_OWNER = 'ask_owner';
/** Its offer (moved here from ask-loop.ts, which stays under ask-routes' 500-line limit). */
export const ASK_OWNER_TOOL: ChatTool = {
  type: 'function',
  function: {
    name: ASK_OWNER,
    description: 'Ask the owner ONE concrete question you need answered before you can do what they asked. Ends this turn.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
      required: ['question'],
    },
  },
};

export function loopRules(today: string, stepNo: number, zone = 'UTC'): string {
  return [
    'HOW THIS CONVERSATION WORKS. Call the tools you are offered to read this site, look at what came back, and read',
    `again if it does not settle the question. You have a few rounds of tool calls, then you must answer. This is round ${stepNo === 1 ? 'one' : 'a later one'}.`,
    'Each tool result is a list of figures: {{id}} = value — label (evidence, from tool, window). Cite a figure as',
    'its {{id}}, exactly as listed; figures from earlier rounds stay citable. Write no digit outside a reference.',
    'Long ids are shown as short references such as ref1. To use one, pass the reference (ref1) as the argument; never',
    'write an id out. Never pass window_handle: the server keeps the window and reads it again for you.',
    'When the owner asks you to do something (create, change, set up, add, track, fix), call the tool that does it, or',
    `call ${ASK_OWNER} with ONE concrete question you need answered first. Looking is not doing. Never say you did`,
    'something no tool did. One change never leads to another: after a change, read or answer.',
    // CVL-770 item 2 (owner, 3 Nov: "So what's the resolution here?" read the same lists and said "inspect").
    'When the owner asks what to fix, or for the resolution: name the page and the element as the figures name them,',
    'and cite the change the figures give for it. "Inspect" or "check what they expected" is not a change. If the',
    'element is named only by its kind ("a section on the home page"), read that page first (cvl_page_content) and say',
    'which part of it, in what the page says. When the fix is asked again, read deeper than before: the page itself',
    '(cvl_page_content) and its recordings (cvl_replays_list), not the same lists again.',
    'When you have enough, answer in text and call no tool.',
    zone === 'UTC'
      ? `Today is ${today} (UTC). Tools count whole UTC days.`
      // CVL-758 (owner Q107): a site not on UTC is read in its own days, the dashboard's, and said in them.
      : `Today is ${today} in this site's own days (${zoneWords(zone)}). Tools count whole days in ${zoneWords(zone)}, as the dashboard does. Say every day and window in ${zoneWords(zone)}, never in UTC.`,
    // CVL-770 (owner, 3 Nov): "this week" was answered for "Monday, the only completed day", and "today" read yesterday.
    `A question about today, this week or this month includes today so far: read through ${today}, and say that today is`,
    'not over yet, for example "Monday and today so far". Never leave today out of such a period, and never call it complete.',
    'Only a period that has ended is read in days that have already closed.',
    // CVL-770 (pitch Q4, 4 Nov): the sheet's window is dates, which no answer can type; every run counted its days in words.
    'Say a period without a number: as the question named it, leaving out any number it had ("this week", "last month");',
    'or "the past week", "the past month" or "the past two months" only when the window\'s dates are that far apart; any',
    'other window, "over this period". Never count its days, in digits or in words.',
  ].join('\n');
}

/**
 * S7: what a skill on the hard lane is told (model-facing). R3-16 measured skills on the hard lane adding 70% more
 * unsupported claims: a playbook teaches method, and its examples read like facts about this site.
 */
export const HARD_QUOTE_RULE = [
  'QUOTE ONLY WHAT A TOOL RETURNED. The playbook above teaches a method; it is not evidence about this site. Every',
  'statement about this site comes from a figure read this turn and cites it by its {{id}}. Where no figure shows',
  'something, say it was not measured; never fill it in from the playbook, its examples or what sites usually see.',
].join('\n');

/**
 * CVL-770 (pitch Q7 live, 4 Nov): an SEO answer read the full crawl's score and led with "Focus first on…", never saying
 * it. Once a site audit's score is a reading, an SEO answer's headline states it, and the pages the crawl covered, by
 * the readings' own ids; before the audit is read there is nothing to say and no rule. Review of #2222 (Ask Lead): only on
 * a question about SEO, so a frozen demo question that reads the crawl on the way (Q8, "What should I fix first?", in 8
 * of 11 runs) keeps its answer's shape.
 */
const ABOUT_SEO = /\b(seo|search|rank\w*|crawl|audit|score)\b/i;
export function seoScoreLead(citations: LoopState['citations'], question: string): string | null {
  if (!ABOUT_SEO.test(question)) return null;
  const ids = Object.keys(citations ?? {});
  const score = ids.filter((id) => id.endsWith('seoaudit.score')).at(-1); // the latest read, when it was read twice
  if (!score) return null;
  // Each from the same read as the score: its pages, its scale and (Q7 live, 4 Nov) its weakest pillar, which the crawler
  // [removed when published: a note that named a real site or a private business detail]
  const same = (name: string) => ids.find((id) => id === score.replace(/score$/, name));
  const [pages, of, weakest] = [same('pages'), same('score_of'), same('weakest')];
  const figures = [`the site audit's score ({{${score}}}${of ? ` out of {{${of}}}` : ''})`,
    ...(pages ? [`the pages its crawl covered ({{${pages}}})`] : []), ...(weakest ? [`its weakest area ({{${weakest}}})`] : [])];
  const listed = figures.length > 1 ? `${figures.slice(0, -1).join(', ')} and ${figures.at(-1)}` : figures[0];
  const states = `that score${of ? ' out of its scale' : ''}${pages ? ' and those pages' : ''}${weakest ? ', and names its weakest area' : ''}`;
  return `THE SITE AUDIT'S SCORE LEADS. The figures include ${listed}. When this answer is about SEO, its headline line states ${states}; the problems the crawl found follow as the list.`;
}

/** The system prompt for a step: the spine, the loaded skills (and the hard lane's rule under them), the loop's rules. */
export function systemPrompt(state: LoopState, today: string, stepNo: number, hardQuoteRule = true, zone = 'UTC'): string {
  const skills = skillSections(state.skills.map((name) => ({ name, references: [] })));
  const rule = skills && state.lane === 'hard' && hardQuoteRule ? `\n\n${HARD_QUOTE_RULE}` : '';
  const seo = seoScoreLead(state.citations, state.question);
  return [ASK_SPINE, ...(skills ? [`${skills}${rule}`] : []), loopRules(today, stepNo, zone), ...(seo ? [seo] : [])].join('\n\n');
}
