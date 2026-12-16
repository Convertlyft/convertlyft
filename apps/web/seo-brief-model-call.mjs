// CVL-626 (2026-11-16) — the brief writer's model call, split out of seo-flow-briefs.mjs at the 500-line ceiling.
//
// ONE TIME BUDGET FOR THE WRITE, shared by its two calls (BRIEF_WRITE_BUDGET_MS). Each call used to have its own
// 60 seconds. On prod, 8 briefs then failed the same way: the model had started to answer, the timer cut the reply
// while it was still arriving, and the second call was cut the same way, on all three tries of each brief.
//   - A cut reply is a TIMEOUT (model_timeout), whether the timer fired before the model answered or while its reply
//     was arriving. It was stored as model_error, which read as the model's fault.
//   - A cut call is ONE LEDGER ROW (status 'aborted'). A reply cut mid-arrival wrote none, so those calls were
//     invisible to the ledger. Its tokens and cost are unknown and stay empty: never an estimate (CVL-647).
//   - A timeout ENDS THE WRITE: the budget is spent, so a second call would be cut at once. The first call now has
//     more time than both old calls had together. A fast failure (an error status, a dropped connection) still gets
//     its second call, with the time that is left.
// So one write never takes longer than its budget, which is what the functions that run it are sized against
// (tests/seo-brief-write-budget-fits-cvl626.test.ts).
import { BRIEF_MAX_TOKENS, BRIEF_WRITE_BUDGET_MS } from './seo-flow-briefs-limits.mjs';

/**
 * Ask the model for one brief's suggestions: at most two calls inside `budgetMs`. Answers the reply's JSON body, or
 * throws an error carrying `modelKind` (seo-brief-failure.mjs kindOf). `record(facts)` writes one vendor_calls row.
 * @param {{ fetchImpl: typeof fetch, key: string, model: string, prompt: string,
 *           record: (facts: object) => Promise<unknown>, budgetMs?: number }} o
 */
export async function askBriefModel({ fetchImpl, key, model, prompt, record, budgetMs = BRIEF_WRITE_BUDGET_MS }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  /** The error of a call that got no reply. Out of time: one 'aborted' row and a timeout, whatever `status` says. */
  const noReply = async (error, attempt, status) => {
    const cut = ctrl.signal.aborted;
    if (cut || status) await record({ status: cut ? 'aborted' : status, meta: { attempt } });
    return Object.assign(error instanceof Error ? error : new Error(String(error)), { modelKind: cut ? 'model_timeout' : 'model_error' }); // CVL-790
  };
  const ask = async (attempt) => {
    let res;
    try {
      res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', signal: ctrl.signal,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, reasoning: { effort: 'low' }, max_tokens: BRIEF_MAX_TOKENS, usage: { include: true }, messages: [{ role: 'user', content: prompt }] }),
      });
    } catch (error) {
      throw await noReply(error, attempt, 'transport');
    }
    if (!res.ok) {
      await record({ status: `http_${res.status}`, meta: { attempt } });
      throw Object.assign(new Error(`model answered ${res.status}`), { modelKind: 'model_error' });
    }
    let body;
    try {
      body = await res.json();
    } catch (error) {
      throw await noReply(error, attempt, null); // not cut: a page, not a reply (CVL-790 review), and no row, as before
    }
    await record({
      status: 'ok', model: body?.model ?? null, vendorRequestId: body?.id ?? null,
      inputTokens: body?.usage?.prompt_tokens ?? null, outputTokens: body?.usage?.completion_tokens ?? null,
      costUsd: typeof body?.usage?.cost === 'number' ? body.usage.cost : null, meta: { attempt },
    });
    return body;
  };
  try {
    // One retry, with the time that is left; none after a timeout.
    return await ask(1).catch((error) => { if (ctrl.signal.aborted) throw error; return ask(2); });
  } finally {
    clearTimeout(timer);
  }
}
