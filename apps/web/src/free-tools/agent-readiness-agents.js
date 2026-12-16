/**
 * CVL-558 — the AI-agent table for the free /agent-readiness result, split out of agent-readiness-result.js (review 2026-10-29:
 * that file was over the 500-line rule). Text only: every node is built with createElement and filled with textContent.
 */

import { CONTRADICTION_WORDS, LIVE_WORDS, ROBOTS_WORDS, groupAgents, robotsUnreadWords, rowState } from '../dashboard/seo/ai-agents';
import { ALL_AGENTS, EXCEPTIONS_CAPTION, agentExceptions } from '../dashboard/seo/agent-next';
import { el, p, table } from './agent-readiness-dom';

/** What one row says about robots.txt: a rule is quoted only when the site served the file (one rule for both tables). */
function robotsCell(ai, s) {
  return ai.robotsTxt === true ? ROBOTS_WORDS[s.robots] : ai.robotsTxt === false ? ROBOTS_WORDS.none : ROBOTS_WORDS.unknown;
}

export function agents(ai) {
  const box = el('section', { className: 'ar-block', 'aria-labelledby': 'ar-agents', 'data-evidence': 'ai-agents' });
  box.appendChild(el('h3', { id: 'ar-agents', text: 'AI agents and your robots.txt' }));
  if (!ai) {
    box.appendChild(el('p', { className: 'body', 'data-empty-reason': 'ai-access-not-run', text: 'The AI-agent check did not run on this scan, so no agent is listed. That is not a clean result.' }));
    return box;
  }
  // CVL-558: the counts first, then only the rows that are not "allowed and served"; the whole list stays one click away.
  const ex = agentExceptions(ai);
  box.appendChild(el('p', { className: 'body', id: 'arAgentsLine', text: ex.line }));
  if (ex.rows.length) {
    box.appendChild(table(EXCEPTIONS_CAPTION, ['Agent', 'Operator', 'robots.txt', 'When asked'], ex.rows.map((r) => {
      const s = rowState(r);
      const flag = ai.robotsTxt === true && s.contradiction;
      return { attrs: { 'data-agent-exception': r.agent, ...(flag ? { class: 'ar-flag' } : {}) }, cells: [r.agent, r.vendor, robotsCell(ai, s), flag ? CONTRADICTION_WORDS : (LIVE_WORDS[s.live] ?? LIVE_WORDS['not-probed'])] };
    })));
  }
  const all = el('details', { className: 'ar-details', 'data-evidence': 'ai-agents-all' }, el('summary', { text: ALL_AGENTS(ai.agents?.length ?? 0) }));
  box.appendChild(all);
  allAgents(ai, all);
  box.appendChild(p(ai.llmsTxt === true ? 'llms.txt: published.' : ai.llmsTxt === false ? 'llms.txt: not published.' : 'llms.txt: could not be read.', 'body ar-mute ar-small'));
  return box;
}

/** The whole list, in S15's three groups, inside the closed block. */
function allAgents(ai, box) {
  // Only a robots.txt the site actually served is quoted per agent. With none
  // (or none read), the crawler judged against an empty file, so each row's
  // "allowed" is no rule of the site's: the row says so, and a refusal is
  // never called a contradiction of a rule that is not there. What a missing
  // or failing robots.txt means for the level is the level's to say (R-10).
  const robotsRead = ai.robotsTxt === true;
  box.appendChild(p(robotsRead
    ? `Each agent on our list (dated ${ai.asOf}), what your robots.txt says about it, and what your server did when the scan asked for a page as that agent.`
    : ai.robotsTxt === false
      ? `No robots.txt file was served on this scan, so no rule of yours is quoted for any agent below. Below, each agent on our list (dated ${ai.asOf}) and what your server did when the scan asked as it.`
      : ai.robotsRead?.outcome === 'unreachable'
        ? `${robotsUnreadWords(ai.robotsRead)} Below, each agent on our list (dated ${ai.asOf}).`
        : `Your robots.txt could not be read on this scan. Below, each agent on our list (dated ${ai.asOf}) and what your server did when the scan asked as it.`));
  const { groups, ungrouped } = groupAgents(ai.agents);
  for (const g of [...groups, ...(ungrouped.length ? [{ key: 'other', title: 'Other agents', blurb: '', rows: ungrouped }] : [])]) {
    if (!g.rows.length) continue;
    box.appendChild(el('h4', { text: g.title }));
    if (g.blurb) box.appendChild(p(g.blurb, 'body ar-mute ar-small'));
    box.appendChild(table(`${g.title}: each agent, robots.txt, and the answer when asked`, ['Agent', 'Operator', 'robots.txt', 'When asked'],
      g.rows.map((r) => {
        const s = rowState(r);
        const flag = robotsRead && s.contradiction;
        return {
          attrs: { 'data-agent': r.agent, ...(flag ? { class: 'ar-flag' } : {}) },
          cells: [r.agent, r.vendor, robotsCell(ai, s), flag ? CONTRADICTION_WORDS : (LIVE_WORDS[s.live] ?? LIVE_WORDS['not-probed'])],
        };
      })));
  }
}
