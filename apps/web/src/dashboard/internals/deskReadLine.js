// Owner, 17 Nov, on a live answer: "what is this response .. of stuff jumping around?!" What they did showed the AI's
// reads as tool output ("recall: cvl_kpi", "todos list: 9ad6704f-… (34.035536159601)"). A read is now one plain line
// in the owner's words (DESK.read). The reads that only find the way are not shown, and no id or raw number is: the
// answer, checked figure by figure, carries the numbers.
import { DESK } from '../../../../../packages/db/src/owner-words';

/** Reads that only find the way: memory, the site's context, the tool and playbook lists, who is asking. */
const WAYFINDING = /recall|site_context|search_tools|skills_list|skill_read|whoami|docs_search/;
/** What a read is about, first match wins (the order matters: a "seo_brief" is a brief before it is SEO). */
const ABOUT = [
  [/todo/, 'todos'], [/error|issue/, 'errors'], [/brief/, 'briefs'], [/seo_draft/, 'drafts'],
  [/competitor|serp|link_gap|domain_overview/, 'competitors'], [/ranked_keywords|seo_rank|track_keywords/, 'rankings'],
  [/keyword/, 'keywords'], [/seo_audit|crawl|site_pages|page_speed/, 'audit'], [/seo_|search_console/, 'search'],
  [/funnel|checkout|conversion/, 'funnel'], [/replay|session/, 'recordings'], [/behavior|rage|dead_click|friction|stuck/, 'stuck'],
  [/health|vitals/, 'health'], [/kpi|traffic|attribution|explain|visitor/, 'visitors'],
];

/** What `tool` reads, in the owner's words; null for a read that only finds the way. */
function whatOf(tool) {
  const t = String(tool ?? '');
  if (WAYFINDING.test(t)) return null;
  const key = ABOUT.find(([re]) => re.test(t))?.[1] ?? 'other';
  return DESK.read.what[key];
}

/** The line for a read that ended; null when it is not shown. @param {string} tool @param {boolean} ok */
export function readLine(tool, ok) {
  const what = whatOf(tool);
  return what ? (ok ? DESK.read.done : DESK.read.failed).replace('{what}', what) : null;
}

/** The worker's line and the pointer's tag while a read runs; null when it is not shown. @param {string} tool */
export function readNow(tool) {
  const what = whatOf(tool);
  return what ? DESK.read.now.replace('{what}', what) : null;
}
