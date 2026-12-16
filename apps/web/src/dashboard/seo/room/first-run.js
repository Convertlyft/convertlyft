// [removed when published: a note that named a real site or a private business detail]
// doing, how far it has got and what comes next, why a screen is still empty after it, and when Search Console is next
// read. Pure; the figures are the flow read's (seo-room-reads.mjs readFlow, seo-room-flow-facts.mjs).
import { SEO_FIRST_RUN as W, gscNextLine } from '../../../../../../packages/db/src/owner-words';
import { countOf } from './format';

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);
const andList = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/**
 * The first run's two lines, or null: no crawl yet, a later run, a chain that has finished, or a step that stopped or
 * waits for the owner (the Overview's own cards say those).
 * @returns {{ now: string, next: string | null } | null}
 */
export function firstRunLines(flow) {
  const steps = flow?.steps;
  if (!flow?.firstRun || !Array.isArray(steps) || steps[0]?.status === 'not-started') return null;
  if (steps.some((s) => s.status === 'failed' || s.status === 'waiting')) return null;
  const at = steps.findIndex((s) => s.status !== 'done');
  if (at < 0) return null;
  const step = steps[at];
  const pages = step.counts?.pages ?? 0;
  const now = step.step === 'crawl' ? (pages > 0 ? fill(W.now.crawlPages, { pages: countOf(pages, 'page') }) : W.now.crawl) : W.now[step.step];
  const rest = steps.slice(at + 1).map((s) => W.steps[s.step]);
  return { now, next: rest.length ? fill(W.next, { steps: andList(rest) }) : null };
}

/**
 * Why Content briefs or Competitors is empty once the chain has been through it: no search with measurable demand (no
 * money keyword, CVL-399 #10a), and the one next step. Null while the chain has not got there, or with demand.
 * @param {object | null} flow @param {'briefs' | 'competitors'} screen
 * @returns {{ text: string, action: 'connect' | 'add' } | null}
 */
export function zeroReason(flow, screen) {
  const step = (name) => flow?.steps?.find((s) => s.step === name);
  if (step(screen)?.status !== 'done' || (step('enrich')?.counts?.money ?? 0) > 0) return null;
  return { text: screen === 'competitors' ? W.noDemandCompetitors : W.noDemandBriefs, action: flow.searchConsole?.status === 'not-connected' ? 'connect' : 'add' };
}

/** When Search Console is next read, in the room's UTC words (first-audit.js), or null. */
export const gscWaitingLine = gscNextLine;
