/**
 * JEV IN THE ROOM (S25) — the app's own door to the judgement model.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * A SECOND CLIENT, AND WHY THAT IS NOT DRIFT
 * ────────────────────────────────────────────────────────────────────────────
 * [removed when published: a note that named a real site or a private business detail]
 * different repository, a different deploy and a different key, and the two
 * cannot import from each other. What must not drift is the BEHAVIOUR, and
 * the three rules below are the whole of it:
 *
 *   NULL IS THE ANSWER TO EVERY FAILURE. 429, 529, a timeout, a missing key,
 *   an unparseable reply and an answer outside the closed set all return
 *   null, and null means "not measured" — never a default, never the safest
 *   looking answer. A vendor having a bad minute must not become a claim
 *   about a customer's page.
 *
 *   THE ANSWER SET IS CLOSED. The vendor's own docs say adversarial text "can
 *   move the answer", and the text we send is a page somebody else wrote. The
 *   worst a hostile page can do is make the model pick the wrong word from a
 *   list we wrote.
 *
 *   THE VENDOR IS NEVER NAMED TO AN OWNER. The chip reads "estimated — our
 *   page classifier". Which model we rent this month is our business, and
 *   naming it on a customer screen turns every vendor swap into a support
 *   question.
 *
 * THE KEY IS READ BY NAME AND NEVER LOGGED. `TYPESAFE_API_KEY` in the app
 * environment. The design's M11 leaves "same key or a separate one" as an
 * owner input; this reads whichever is set and has no opinion.
 */

import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';

/** From the vendor's docs, recorded in `docs/seo-revamp-design.md`. */
export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
const JEV_ENDPOINT_PATH = '/v1/systemone';

/** Pinned. A classifier whose weights change underneath a verified threshold
 *  is a threshold that was never verified. */
export const JEV_MODEL = 'jev-1.13.0';

/** About 100 ms is the vendor's documented answer time. A room request is in
 *  front of a person who is waiting, so this is tighter than the crawler's. */
export const JEV_TIMEOUT_MS = 2_000;

export type JevSkip = 'no-key' | 'rate-limited' | 'overloaded' | 'timeout' | 'transport' | 'bad-reply';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * jev-1.13.0 at "$42 / $0.042" per billion / per million tokens: "Charged per
 * input token. Output tokens are free." The token counts are the vendor's own,
 * [removed when published: a note that named a real site or a private business detail]
 */
export const JEV_USD_PER_INPUT_TOKEN = 42 / 1_000_000_000;

export interface JevUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export function jevCostUsd(usage: JevUsage): number {
  return usage.inputTokens * JEV_USD_PER_INPUT_TOKEN;
}

export interface JevDeps {
  readonly fetchImpl?: typeof fetch;
  readonly env?: Record<string, string | undefined>;
  readonly timeoutMs?: number;
  /** Called once per reply that carries the vendor's usage — what that call
   *  was billed for, whatever the answer. A failed call reports nothing. */
  readonly onUsage?: (usage: JevUsage) => void;
  /** 0265: called once per HTTP attempt, failed ones included, with what the
   *  vendor said about it — the facts `recordVendorCall` writes. The cost is
   *  OURS, estimated from the vendor's token counts at the published price. */
  readonly onCall?: (facts: VendorCallFacts) => void;
  /** 0369: called once per answer inside the set, with the vendor's own confidence and per-label
   *  probabilities — each null when absent or not a number in 0..1. */
  readonly onScores?: (scores: JevScores) => void;
}

export interface JevScores {
  readonly confidence: number | null;
  readonly probabilities: Record<string, number> | null;
}

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** The reply's confidence and probabilities, kept only when they are what they claim to be. */
function scoresOf(q: { confidence?: unknown; probabilities?: unknown } | undefined): JevScores {
  const p = q?.probabilities;
  const ok = p !== null && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length > 0
    && Object.values(p).every(unit);
  return { confidence: unit(q?.confidence) ? q.confidence : null, probabilities: ok ? (p as Record<string, number>) : null };
}

/** The reply's `usage`, or null when it is not a pair of whole, non-negative numbers. */
function usageOf(body: unknown): JevUsage | null {
  const u = (body as { usage?: { input_tokens?: unknown; output_tokens?: unknown } })?.usage;
  const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  return u && whole(u.input_tokens) && whole(u.output_tokens)
    ? { inputTokens: u.input_tokens, outputTokens: u.output_tokens }
    : null;
}

/** Why the last call produced nothing. Not thrown: an exception would make
 *  every call site decide again whether a judgement failure should fail a
 *  request, and the answer is always no. */
export let lastSkip: JevSkip | null = null;

function skip(reason: JevSkip): null {
  lastSkip = reason;
  return null;
}

/**
 * Ask a question whose answer must be one of a closed set.
 *
 * THE REQUEST IS A SINGLE NAMED "CHOICE" QUESTION. The vendor's free-text
 * shape (`{model, state, question}`, reading `body.answer`) now answers every
 * call with HTTP 400 `api_usage_error` — verified against the live API. The
 * shape it accepts is a `questions` map of named questions, each carrying its
 * own `instructions` and a `criteria` object (answer -> what that answer
 * means); the reply is `answers.<name>.choice`. One question, named `q`, is
 * all any caller here ever needs.
 *
 * `criteria` is optional per answer — when a caller has no description for
 * one, the answer word itself stands in, which is what every caller that
 * predates this shape (grounding, room-judgements) does implicitly.
 *
 * THE FIRST TOKEN, lowercased, LETTERS OR DIGITS. A model that answers
 * "product page" has still told us something; a model that answers a sentence
 * has not, and its sentence must never reach a screen.
 *
 * Digits are in the pattern because one caller's closed set IS a list of
 * numbers — `bestPageFor` asks the model to pick a candidate by index, which
 * is what stops it naming a page that does not exist. A letters-only match
 * discarded every one of those answers, which a test caught.
 */
export async function askClosed<T extends string>(
  question: string,
  state: string | object,
  answers: readonly T[],
  deps: JevDeps = {},
  criteria?: Partial<Record<T, string | object>>,
): Promise<T | null> {
  lastSkip = null;
  const env = deps.env ?? process.env;
  const key = env.TYPESAFE_API_KEY ?? '';
  if (!key) return skip('no-key');

  const doFetch = deps.fetchImpl ?? fetch;
  const report = (facts: Partial<VendorCallFacts> & { status: string }): void => {
    try {
      deps.onCall?.({ vendor: 'typesafe', endpoint: JEV_ENDPOINT_PATH, modelRequested: JEV_MODEL, costUsd: null, ...facts });
    } catch (error) {
      console.error('[jev] the vendor call hook failed:', (error as Error).message);
    }
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? JEV_TIMEOUT_MS);
  // FIX ROUND 2 (3): the timer stays alive through the BODY READ too, not just `await fetch(...)`.
  // Clearing it right after the headers arrive (the old `finally` here) let a slow or stalled
  // response body run past `JEV_TIMEOUT_MS` unbounded — headers can return in milliseconds while the
  // body never finishes. One `finally` now wraps the whole request, including `res.json()`.
  try {
    let res: Response;
    try {
      res = await doFetch(JEV_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: JEV_MODEL,
          state,
          questions: {
            q: {
              type: 'choice',
              instructions: question,
              criteria: Object.fromEntries(answers.map((a) => [a, criteria?.[a] ?? a])),
            },
          },
        }),
        signal: controller.signal,
      });
    } catch (err) {
      const timedOut = (err as Error)?.name === 'AbortError';
      report({ status: timedOut ? 'aborted' : 'transport' });
      return skip(timedOut ? 'timeout' : 'transport');
    }

    // BY NUMBER, NOT BY CLASS. A 5xx is not automatically "they are busy" and a
    // 4xx is not automatically our fault; these two are the ones the vendor
    // documents, and everything else falls through to `transport` so a new
    // failure mode is visible as itself.
    if (!res.ok) report({ status: `http_${res.status}` });
    if (res.status === 429) return skip('rate-limited');
    if (res.status === 529) return skip('overloaded');
    if (!res.ok) return skip('transport');

    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      report({ status: 'ok' });
      return skip((err as Error)?.name === 'AbortError' ? 'timeout' : 'bad-reply');
    }
    // Billed before the answer is judged: a reply outside the set was still paid for.
    const usage = usageOf(body);
    const served = body as { model?: unknown } | null;
    const q = (body as { answers?: { q?: { choice?: unknown; confidence?: unknown; probabilities?: unknown } } })?.answers?.q;
    const choice = q?.choice;
    const text = typeof choice === 'string' ? choice.trim() : '';
    // The whole reply first, so a member with an underscore (`blog_post`) is not cut at its first
    // word; then the first token, so "blog_index — the news page" still answers. A token outside
    // the set ("not", "i") is null, never a guess.
    const members = answers as readonly string[];
    const whole = text.toLowerCase().replace(/^["'`\s]+|["'`\s.!,;:]+$/g, '');
    const word = text.toLowerCase().match(/[a-z0-9_]+/)?.[0] ?? '';
    const picked = text === '' ? null : members.includes(whole) ? whole : members.includes(word) ? word : null;
    const scores = scoresOf(q);
    report({
      status: 'ok',
      model: typeof served?.model === 'string' ? served.model : null,
      // [removed when published: a note that named a real site or a private business detail]
      vendorRequestId: res.headers.get('x-typesafe-request-id'),
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      costUsd: usage ? jevCostUsd(usage) : null,
      costSource: usage ? 'estimated' : null,
      // CVL-388 S4: the answer and its confidence ride the row, so a floor is fitted without asking again.
      meta: { answer: picked, ...scores },
    });
    if (usage) deps.onUsage?.(usage);
    if (text === '') return skip('bad-reply');
    if (picked !== null) deps.onScores?.(scores);
    return picked as T | null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `askClosed` with its deps bound once, and each call's own `onCall` — for a caller that asks many
 * questions at once (the page-types job, 6 at a time) and must meter each call by itself. Never read
 * `lastSkip` behind it: that global is shared across concurrent calls; `onCall`'s status is per call.
 * The caller then names no vendor call of its own: it holds this client's function, metered here.
 */
export function boundAskClosed(deps: Omit<JevDeps, 'onCall'>) {
  return <T extends string>(
    question: string,
    state: string,
    answers: readonly T[],
    criteria: Partial<Record<T, string>> | undefined,
    onCall: (facts: VendorCallFacts) => void,
  ): Promise<T | null> => askClosed(question, state, answers, { ...deps, onCall }, criteria);
}
