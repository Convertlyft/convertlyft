/**
 * THE SECOND ROUTE — at most once, and only when a reading refused and named
 * a tool the turn did not run.
 *
 * MEASURED ON PRODUCTION THE MOMENT THE SITE READINGS SHIPPED (2026-09-02,
 * `POST /api/ask` on the dogfood workspace, "what pages are on my site?"):
 * the router picked `cvl_site_pages`, the reading refused — the site had
 * never been crawled, "run cvl_run_crawl first" — and the answer ended "if
 * you want, I can run the crawl from SEO → Site crawl". It could have run it.
 * It did not, because the router runs ONCE, before any reading, and can never
 * see what its picks came back with. docs/design/JARVIS-BASELINE.md §3 calls
 * this step 2: "a turn is zero or more steps; tools owe another request →
 * next step", bounded to one.
 *
 * WHAT STAYS TRUE. The model still picks a name from the fixed menu and
 * supplies validated arguments; the second route is the same routing call
 * with one more sentence in its situation — the refusal, verbatim, which is
 * OUR copy naming OUR tool. Nothing here composes a request. Reads it picks
 * run as reads; a write it picks counts against the same three-per-turn cap
 * and rides the same allowlist. One extra routing call (~cents in thousandths,
 * ~three seconds), only on the turns that hit a refusal with a way forward.
 */
import { ASK_TOOL_NAMES, type AskToolOutcome, type AskToolRequest } from './ask-tools.ts';

/**
 * THE QUESTION VERB (T5.2) — one short question to the owner, instead of a
 * guess. Available ONLY here, on the second route: the first route has read
 * nothing yet and cannot know the readings would not answer, so a question
 * from it is ignored by construction (`ask-turn.ts` never reads it there).
 *
 * "How many sessions this week?" was answered 628, 628 and 117 within four
 * minutes (JARVIS-BASELINE.md §1, class 4) because the window was ambiguous and
 * the model picked one each time. It had no way to ask. Now it has one, and
 * only one per turn — the second route runs at most once.
 *
 * OPTIONS KEEP THEIR RAW LABELS. "(Recommended)" is a prose convention on the
 * label, parsed back out by a rich renderer and printed as-is by a plain one,
 * so both work from the same payload. Free text is always accepted; it is a
 * property of the surface, not a field here.
 */
export interface AskQuestion {
  question: string;
  options: string[];
}

export const ASK_QUESTION_MAX = 240;
export const ASK_OPTION_MAX = 80;
export const ASK_OPTIONS_MAX = 4;

/** The model's question, cleaned or refused whole — half a question is worse
 *  than none, so a bad field drops the lot. */
export function resolveAsk(value: unknown): AskQuestion | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const q = (value as { question?: unknown }).question;
  if (typeof q !== 'string') return null;
  const question = q.replace(/\s+/g, ' ').trim();
  if (question === '' || question.length > ASK_QUESTION_MAX) return null;
  const raw = (value as { options?: unknown }).options;
  const options: string[] = [];
  if (raw !== undefined) {
    if (!Array.isArray(raw)) return null;
    for (const o of raw) {
      if (typeof o !== 'string') return null;
      const label = o.replace(/\s+/g, ' ').trim();
      if (label === '' || label.length > ASK_OPTION_MAX) return null;
      if (!options.includes(label)) options.push(label);
      if (options.length >= ASK_OPTIONS_MAX) break;
    }
  }
  return { question, options };
}

const TOOL_NAME = /\bcvl_[a-z_]+\b/g;

/** The refusals that name a tool this turn did not run, and the names. */
export function refusedHints(outcomes: readonly AskToolOutcome[]): { lines: string[]; named: string[] } {
  const ran = new Set(outcomes.map((o) => o.name));
  const allowed = new Set<string>(ASK_TOOL_NAMES);
  const lines: string[] = [];
  const named: string[] = [];
  for (const o of outcomes) {
    if (o.ok || !o.refusal) continue;
    const hinted = [...o.refusal.matchAll(TOOL_NAME)].map((m) => m[0]).filter((n) => allowed.has(n) && !ran.has(n) && n !== o.name);
    if (hinted.length === 0) continue;
    lines.push(`${o.name} refused: ${o.refusal}`);
    for (const n of hinted) if (!named.includes(n)) named.push(n);
  }
  return { lines, named };
}

/** The sentence added to the router's situation for the second pass. */
export function secondRouteSituation(base: string | null, lines: readonly string[]): string {
  const sheet = lines.join('\n');
  return (
    `${base ? `${base} ` : ''}THE READINGS YOU CHOSE HAVE RUN, and one refused with a way forward:\n${sheet}\n` +
    'Choose again — only the tool(s) the refusal names, if they would now answer the person, else {"tools":[]}. ' +
    'A verb it names runs immediately and the person is told what changed; they asked, so do not defer to them. ' +
    'If no reading can answer without one thing only the person knows — which site, which window, which funnel — ' +
    'ask ONE short question instead of guessing: {"tools":[],"ask":{"question":"…","options":["… (Recommended)","…"]}}. ' +
    'Never ask for anything a reading could have answered.'
  );
}

/** What the second route may run: the named tools the router actually chose, capped at two. */
export function secondRoutePicks(decision: readonly AskToolRequest[], named: readonly string[]): AskToolRequest[] {
  const picks: AskToolRequest[] = [];
  for (const r of decision) {
    if (!named.includes(r.name)) continue;
    if (picks.some((p) => p.name === r.name)) continue;
    picks.push(r);
    if (picks.length >= 2) break;
  }
  return picks;
}
