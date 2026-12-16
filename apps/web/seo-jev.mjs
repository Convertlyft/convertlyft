// THE SEO SERVICE'S DOOR TO THE JUDGEMENT MODEL (SEO marginal gains S3a, 2026-10-15).
//
// The SEO flow runs on Vercel as plain .mjs (scripts/build-staging.mjs copies apps/web as it is),
// so it cannot import connect-server's TypeScript client (apps/connect-server/lib/jev.ts). This is
// the same client, restated; tests/seo-jev.test.ts pins the request shape and the rules equal:
//
//   NULL IS THE ANSWER TO EVERY FAILURE — a missing key, 429, 529, a timeout, an unreadable reply,
//   an answer outside the closed set. Null is "not checked", never the safest-looking answer.
//   THE ANSWER SET IS CLOSED — the worst a page can make it say is another word from our list.
//   THE VENDOR IS NEVER NAMED TO AN OWNER — owners read "estimate".
//   EVERY HTTP ATTEMPT IS ONE vendor_calls ROW — `onCall(facts)`; the price is the vendor's token
//   count at its published rate ($42 per billion input tokens; output free), marked estimated.
export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const JEV_ENDPOINT_PATH = '/v1/systemone';
export const JEV_MODEL = 'jev-1.13.0';
export const JEV_TIMEOUT_MS = 2_000;
export const JEV_USD_PER_INPUT_TOKEN = 42 / 1_000_000_000;

const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const unit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
/** The answer's confidence and probabilities, kept only when they are what they claim to be. */
function scoresOf(a) {
  const p = a?.probabilities;
  const ok = p !== null && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length > 0 && Object.values(p).every(unit);
  return { confidence: unit(a?.confidence) ? a.confidence : null, probabilities: ok ? p : null };
}

/**
 * One closed question. `answers` is the whole set; `criteria` describes an answer (the word itself
 * when absent) — a sentence, or an object such as { what, not_for } (the vendor's documented shape
 * for options that get confused). `state` may be text or a labelled object. Returns a member of
 * `answers`, or null. `onScores` (CVL-382, as in connect-server's client) hears the vendor's own
 * confidence and probabilities for an answer inside the set — each null when not a number in 0..1.
 * @template {string} T
 * @param {string} question @param {string | object} state @param {readonly T[]} answers
 * @param {{ env?: Record<string, string | undefined>, fetchImpl?: typeof fetch, timeoutMs?: number, onCall?: (facts: object) => unknown,
 *           onScores?: (scores: { confidence: number | null, probabilities: Record<string, number> | null }) => void }} [deps]
 * @param {Partial<Record<T, string | object>>} [criteria]
 * @returns {Promise<T | null>}
 */
export async function askClosed(question, state, answers, deps = {}, criteria = {}) {
  const key = (deps.env ?? process.env).TYPESAFE_API_KEY ?? '';
  if (!key) return null;
  const report = async (facts) => {
    try {
      await deps.onCall?.({ vendor: 'typesafe', endpoint: JEV_ENDPOINT_PATH, modelRequested: JEV_MODEL, costUsd: null, ...facts });
    } catch (error) {
      console.error('[jev] the vendor call hook failed:', error?.message);
    }
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? JEV_TIMEOUT_MS);
  try {
    let res;
    try {
      res = await (deps.fetchImpl ?? fetch)(JEV_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: JEV_MODEL,
          state,
          questions: { q: { type: 'choice', instructions: question, criteria: Object.fromEntries(answers.map((a) => [a, criteria[a] ?? a])) } },
        }),
        signal: ctrl.signal,
      });
    } catch (error) {
      await report({ status: error?.name === 'AbortError' ? 'aborted' : 'transport' });
      return null;
    }
    if (!res.ok) { await report({ status: `http_${res.status}` }); return null; }
    let body;
    try {
      body = await res.json();
    } catch {
      await report({ status: 'ok' });
      return null;
    }
    const u = body?.usage;
    const usage = u && whole(u.input_tokens) && whole(u.output_tokens) ? u : null;
    const choice = body?.answers?.q?.choice;
    const text = typeof choice === 'string' ? choice.trim() : '';
    const wholeWord = text.toLowerCase().replace(/^["'`\s]+|["'`\s.!,;:]+$/g, '');
    const word = text.toLowerCase().match(/[a-z0-9_]+/)?.[0] ?? '';
    const picked = !text ? null : answers.includes(wholeWord) ? wholeWord : answers.includes(word) ? word : null;
    const scores = scoresOf(body?.answers?.q);
    await report({
      status: 'ok',
      model: typeof body?.model === 'string' ? body.model : null,
      vendorRequestId: res.headers?.get?.('x-typesafe-request-id') ?? null,
      inputTokens: usage?.input_tokens ?? null,
      outputTokens: usage?.output_tokens ?? null,
      costUsd: usage ? usage.input_tokens * JEV_USD_PER_INPUT_TOKEN : null,
      costSource: usage ? 'estimated' : null,
      // CVL-388 S4: the answer and its confidence ride the row, so a floor is fitted without asking again.
      meta: { answer: picked, ...scores },
    });
    if (picked !== null) deps.onScores?.(scores);
    return picked;
  } finally {
    clearTimeout(timer);
  }
}
