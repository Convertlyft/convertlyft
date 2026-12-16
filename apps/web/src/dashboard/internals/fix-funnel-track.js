// CVL-461 S5 — the fix funnel, counted through the app's own Convertlyft tag (window.convertlyft.track; prod only,
// like internals/upgrade-prompt-track.js). No tag (staging, local) = nothing happens.
//
// One event, fix_funnel, with the step and the site the owner is working on (`ws`, a workspace id); never a page
// address, a title or any text the site wrote:
//   audit_view       SEO › Site audit opened
//   issue_open       a finding's card opened (`issue`: its type id; `via`: 'list' or 'show_me', a to-do's Show me)
//   copy_developer   "Copy for your developer" copied a finding (`issue`)
//   fix_claimed      "I fixed it" on a crawl to-do: a crawl problem, or the smaller ones rolled up (`rule`)
//   recheck_verdict  "Check again" answered (`issue`; `outcome`: result | failed; `fixed`, `still`: page counts)
// The MCP door's calls are api_audit's (cvl_seo_audit, cvl_todo_mark), and a confirmed fix is the to-do's own row
// (todos.status confirmed_fixed, verified_at): scripts/s5-fix-funnel.ts counts all of them per site and day.
import { sendUpgradeEvent } from './upgrade-prompt-track';

/** The crawl to-dos whose "I fixed it" is a fix on the site (seo.crawl-stale asks for a crawl, not a fix). */
export const CRAWL_FIX_RULES = ['seo.crawl-problem', 'seo.crawl-more'];
export const FUNNEL_STEPS = ['audit_view', 'issue_open', 'copy_developer', 'fix_claimed', 'recheck_verdict'];
const KEPT = ['issue', 'via', 'rule', 'outcome', 'fixed', 'still'];

/** The event's properties, or null for a step this file does not name or a missing site. */
export function funnelProps(step, ws, extra = {}) {
  if (!FUNNEL_STEPS.includes(step) || typeof ws !== 'string' || !ws) return null;
  const props = { step, ws };
  for (const k of KEPT) if (extra?.[k] !== undefined && extra[k] !== null) props[k] = extra[k];
  return props;
}

/** "Check again"'s answer (recheck.js recheckState) as the verdict step's properties. */
export function verdictOf(state) {
  if (state?.kind === 'result') return { outcome: 'result', fixed: state.fixed?.length ?? 0, still: state.still?.length ?? 0 };
  if (state?.kind === 'failed') return { outcome: 'failed' };
  return null;
}

/** Never throws, never rejects. */
export function sendFunnelStep(step, ws, extra = {}, opts = {}) {
  const props = funnelProps(step, ws, extra);
  return props ? sendUpgradeEvent('fix_funnel', props, opts) : Promise.resolve();
}
