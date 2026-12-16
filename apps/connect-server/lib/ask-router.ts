/**
 * THE JEV ROUTER (CVL-650, Ask S6): which lane answers a question (G5's lanes, ask-lanes.ts).
 *
 * WHAT JEV SEES (G14, owner 10-31): the owner's new question, the page's name and the names of the skills it can pick
 * from. Never visitor text, recordings, tool results, site figures, the site's address, past conversations or a summary.
 * `routeLane` builds the one object it sends from those three inputs only (pinned by a test on the request body).
 *
 * IF JEV IS DOWN OR SLOW (G14): the question takes the why lane (Terra) and the trail says "picked without the router".
 * A question never fails because of Jev. Every call is a vendor_calls row through the caller's hook (askClosed's onCall:
 * vendor typesafe, cost estimated from the vendor's tokens).
 *
 * The model (jev-1.13.0) and the timeout (2,000 ms) are jev.ts's, pinned there for every Jev call the app makes.
 */
import { askClosed, type JevDeps } from './jev.ts';
import { ASK_LANE_NAMES, DEFAULT_LANE, type AskLaneName } from './ask-lanes.ts';
import { chooseSkills, skillNames, skillsFromMessage, SKILL_NAMES } from './ask-skills.ts';

/** Only real skill names ever reach Jev (review-2022 M-1: a caller's list is filtered, never sent as given). */
const skillNamesOnly = (names: readonly string[]): string[] => names.filter((n) => SKILL_NAMES.includes(n));

export const ROUTE_QUESTION = 'Which kind of request is this message from a website owner to their analytics assistant?';

/**
 * What each lane is for, as Jev reads it (model-facing, never owner text). Written from the lane definitions alone (G5,
 * the spine's lanes), with no example question: review-2013 HIGH 3 found the spike's wording quoting and echoing the
 * scored set, which would let the shadow run measure its own examples instead of Jev.
 */
export const LANE_CRITERIA: Readonly<Record<AskLaneName, string>> = {
  figures: 'A request for one or a few counts, totals, rates or a short ranked list read straight from the site’s own data, with no reason, cause or advice asked for. Never a diagnosis (where visitors struggle or leave, whether something is failing) and never a request to build or set up something.',
  help: 'A question about the product itself: what a term or a screen means, how a feature works, or how to set something up or connect something. It needs none of the site’s own data.',
  why: 'A request to explain one change or one problem in the site’s own data: its cause, a comparison that joins a few readings, or whether a belief the owner states about their numbers is true. A diagnosis is this lane even when it is worded as where or whether: which step or page visitors struggle at or leave from, and whether the tracking or any part of the site is failing at the moment.',
  do: 'A request to make, build, change, switch on or off, or add something in the owner’s Convertlyft account or settings, such as a saved funnel, goal, alert or report, even when the same request also wants the counts that new thing would show.',
  hard: 'A request for a judgement across the whole site that weighs many different readings against each other: ranking problems, setting priorities, judging the effect of something on the site, or comparing the site with other sites.',
};

export interface RouteInput {
  question: string;
  /** The page's name (a dashboard page slug). */
  page: string;
  /** The names of the skills the router may pick from (S7 fills them; none until then). */
  skills: readonly string[];
}

/** `by`: jev = Jev picked it; fallback = Jev gave nothing (down, slow, no key, an answer outside the set). */
export interface Route {
  lane: AskLaneName;
  by: 'jev' | 'fallback';
  /** The last vendor call's status when Jev gave nothing (aborted, http_529, ok with no usable answer), or no-key. */
  why: string | null;
}

/** Jev's answer when no playbook is needed. */
export const NO_SKILL = 'none';
export const SKILL_QUESTION = 'Which playbook should the assistant read before answering this website owner?';

/**
 * S7 (CVL-651): the skills a turn loads, chosen by the server, never by the model. `by`: owner = the owner named one
 * in their own message (skillsFromMessage: their text only, the T5.4 boundary); jev = Jev picked it; none = Jev said
 * no playbook; fallback = Jev gave nothing. `jev` is Jev's own answer, kept for the trail.
 */
export interface SkillRoute { names: string[]; by: 'owner' | 'jev' | 'none' | 'fallback'; jev: string | null }

/** A turn's route: the lane (routeLane) and the skills (routeSkill), asked of Jev side by side. */
export interface TurnRoute extends Route { skills: SkillRoute }

export async function routeLane(input: RouteInput, deps: JevDeps = {}): Promise<Route> {
  let status: string | null = null;
  const state = { message: input.question, page: input.page, skills: skillNamesOnly(input.skills) };
  const lane = await askClosed(ROUTE_QUESTION, state, ASK_LANE_NAMES, {
    ...deps,
    onCall: (facts) => {
      status = facts.status ?? null;
      deps.onCall?.(facts);
    },
  }, LANE_CRITERIA);
  return lane ? { lane, by: 'jev', why: null } : { lane: DEFAULT_LANE, by: 'fallback', why: status ?? 'no-key' };
}

/**
 * S7: which playbook, of the skills `input.skills` names. G14: Jev gets the question, the page and the skill NAMES,
 * nothing else (no descriptions: the answer set is the names themselves). The owner's own picks go first; Jev's pick
 * fills the rest, up to MAX_SKILLS_PER_TURN (chooseSkills).
 */
export async function routeSkill(input: RouteInput, deps: JevDeps = {}): Promise<SkillRoute> {
  const owner = skillNames(skillsFromMessage(input.question));
  const offered = skillNamesOnly(input.skills);
  const state = { message: input.question, page: input.page, skills: offered };
  const jev = offered.length === 0 ? null : await askClosed(SKILL_QUESTION, state, [...offered, NO_SKILL], deps);
  const picked = jev && jev !== NO_SKILL ? [{ name: jev, references: [] as string[] }] : [];
  const names = skillNames(chooseSkills(input.question, picked));
  const by = owner.length > 0 ? 'owner' : jev === null ? 'fallback' : jev === NO_SKILL ? 'none' : 'jev';
  return { names, by, jev };
}

/** Both questions at once: the lane and the skills (two Jev calls, side by side; each metered by the caller's hook). */
export async function routeTurn(input: RouteInput, deps: JevDeps = {}): Promise<TurnRoute> {
  const [lane, skills] = await Promise.all([routeLane(input, deps), routeSkill(input, deps)]);
  return { ...lane, skills };
}

/** The quick lanes (Luna): a hard question routed here is a failure whatever the match rate (Orchestrator's G29 ruling). */
export const QUICK_LANES: readonly AskLaneName[] = ['figures', 'help'];

export interface ShadowRow { id: string; want: AskLaneName; got: AskLaneName; by: Route['by'] }

/**
 * SHADOW MODE's verdict over the hand-labelled lane-truth set (R3-12: labels by hand, never Jev's). G29: R is at least
 * 90% lane match; the Orchestrator's ruling (1 Nov) measures it on the 40 open questions, 36 of 40, and no hard question
 * to a quick lane. ONLY JEV'S OWN PICKS MATCH (review-2013 HIGH 3): a fallback lands on the why lane, which is the
 * truth for many questions, so a fallback is never a match and a run with Jev down cannot pass.
 */
export function shadowVerdict(rows: readonly ShadowRow[], need = 36): { matched: number; of: number; hardToQuick: number; fallbacks: number; pass: boolean } {
  const matched = rows.filter((r) => r.by === 'jev' && r.got === r.want).length;
  const hardToQuick = rows.filter((r) => r.want === 'hard' && QUICK_LANES.includes(r.got)).length;
  const fallbacks = rows.filter((r) => r.by === 'fallback').length;
  return { matched, of: rows.length, hardToQuick, fallbacks, pass: matched >= need && hardToQuick === 0 };
}

/** One lane up when an answer comes back empty or failed (Q47 default): quick → why, why or do → hard, hard → none. */
export const LANE_UP: Readonly<Record<AskLaneName, AskLaneName | null>> = {
  figures: 'why',
  help: 'why',
  why: 'hard',
  do: 'hard',
  hard: null,
};
