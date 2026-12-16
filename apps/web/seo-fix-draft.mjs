// "WRITE THE FIX" — A REAL DRAFT FOR A CONTENT ISSUE (SEO marginal gains S3d; owner rulings
// 2026-10-15, grill Q8/Q9).
//
// The room's old "Fix with draft" saved a blank row for every issue on every page — robots.txt and
// redirects included — and opened "Untitled draft". Now:
//   - only the issues a title, a meta description or a main heading can fix are offered (FIXABLE —
//     the room's subset of copy-table.js WRITABLE: the body-text ones need a writing plan instead);
//   - the draft is written from the page's OWN words (the crawler's stored text of that page), each
//     field through the draft gate (seo-draft-gate.mjs); a field that does not pass is not invented —
//     if nothing passes, nothing is saved and the owner is told why;
//   - one model call, metered and charged like the room's other model writes.
import { FILL_RE, GATE_REASON, gateDraft, gateLine, gateSentence, isMetaTalk, sentences } from './seo-draft-gate.mjs';
import { spiderPageText } from './seo-spider-client.mjs';
import { recordVendorCall } from './vendor-calls.mjs';
import { holdPlatformSpend, releasePlatformSpend, spendBlock } from './seo-guards.mjs';
import { FIXABLE } from './seo-fix-ids.mjs';

export const FIX_MODEL = 'openai/gpt-5-mini';
export const FIX_FEATURE = 'seo-fix-draft';
// CVL-388 (2026-10-22): the reasoning counts against max_tokens. At 800 the model spent 768 on reasoning and the
// answer was cut off (finish_reason "length") in 5 of 8 writes on the real /demo text — "did not answer" for a
// call that answered. Room for the reasoning and the few lines asked for.
export const FIX_MAX_TOKENS = 4000;
/** openai/gpt-5-mini on OpenRouter, read off its models API on 2026-11-01: $0.25 per million prompt tokens, $2 per million completion. */
export const FIX_USD_PER_TOKEN = Object.freeze({ prompt: 0.25e-6, completion: 2e-6 });
/** CVL-712: the call's worst case: FIX_MAX_TOKENS out and the prompt's own UTF-8 bytes in (a token is at least one byte); one attempt. */
export const fixHoldUsd = (prompt) => FIX_MAX_TOKENS * FIX_USD_PER_TOKEN.completion + Buffer.byteLength(prompt, 'utf8') * FIX_USD_PER_TOKEN.prompt;
export { FIXABLE, isFixable } from './seo-fix-ids.mjs';
const LIMITS = { title: '30 to 60 characters', meta: '120 to 160 characters', h1: 'under 70 characters' };

/**
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, pool: any, env: Record<string, string | undefined>, fetchImpl?: typeof fetch,
 *           readPage?: (runId: string, url: string) => Promise<{ title?: string | null, description?: string | null, h1?: string | null, headings?: string[], text?: string }> }} deps
 * @param {{ ws: string, issueId: string, pageUrl: string, issueTitle?: string }} input
 * @returns {Promise<{ ok?: boolean, draftId?: string, fields?: string[], written?: Record<string, string>, _status?: number, error?: string, reason?: string, words?: string[] }>}
 */
export async function writeFix(deps, { ws, issueId, pageUrl, issueTitle = issueId }) {
  const fields = FIXABLE[issueId];
  if (!fields) return { _status: 409, error: 'not_writable', reason: 'Words on the page cannot fix this one. See How to fix.' };
  const blocked = await spendBlock(deps.pool, ws, deps.env);
  if (blocked) return { _status: 402, error: blocked.error ?? 'blocked', reason: blocked.reason };
  const [crawl] = await deps.q(`select task_id from seo_audit_runs where workspace_id = $1 and status = 'done' and task_id is not null and source <> 'list'
                                 order by finished_at desc nulls last limit 1`, [ws]);
  if (!crawl) return { _status: 409, error: 'no_crawl', reason: 'Crawl the site first; the fix is written from the page as the crawl read it.' };
  const page = await (deps.readPage ?? ((runId, url) => spiderPageText(deps.env, { ws, runId, url })))(crawl.task_id, pageUrl).catch(() => null);
  const own = `${page?.title ?? ''}. ${page?.description ?? ''}. ${page?.h1 ?? ''}. ${(page?.headings ?? []).join('. ')}. ${page?.text ?? ''}`.slice(0, 12_000);
  if (!page || own.replace(/[.\s]/g, '').length < 40) return { _status: 409, error: 'no_text', reason: 'We could not read enough of this page to write from it.' };

  const prompt = [
    `Write ${fields.map((f) => `a new ${f === 'meta' ? 'meta description' : f === 'h1' ? 'main heading (H1)' : 'page title'} (${LIMITS[f]})`).join(' and ')} for this page.`,
    `The problem to fix: ${issueTitle}.`,
    `Its title now: "${page.title ?? ''}". Its meta description now: "${page.description ?? ''}". Its main heading now: "${page.h1 ?? ''}".`,
    'Use ONLY facts in PAGE TEXT. No price, number, time, guarantee or name the page does not say. No promises about rankings or traffic.',
    // [removed when published: a note that named a real site or a private business detail]
    'Write every name exactly as PAGE TEXT writes it: never shorten or abbreviate one.',
    `PAGE TEXT:\n${own}`,
    `Answer JSON only: {${fields.map((f) => `"${f}": string`).join(', ')}}`,
  ].join('\n');
  // CVL-712: held on the platform day for the call, and let go once its cost is on vendor_calls (finally, below).
  const held = await holdPlatformSpend(deps.pool, ws, fixHoldUsd(prompt), deps.env);
  if (!held.hold) return { _status: 402, error: held.error ?? 'blocked', reason: held.reason };
  let body;
  try {
    const res = await (deps.fetchImpl ?? fetch)('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${deps.env.OPENROUTER_API_KEY ?? ''}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: FIX_MODEL, reasoning: { effort: 'low' }, max_tokens: FIX_MAX_TOKENS, usage: { include: true }, messages: [{ role: 'user', content: prompt }] }),
    });
    body = res.ok ? await res.json() : null;
    await recordVendorCall(deps.pool, { workspaceId: ws, vendor: 'openrouter', endpoint: '/chat/completions', feature: FIX_FEATURE, modelRequested: FIX_MODEL,
      status: res.ok ? 'ok' : `http_${res.status}`, model: body?.model ?? null, vendorRequestId: body?.id ?? null, costUsd: typeof body?.usage?.cost === 'number' ? body.usage.cost : null });
  } catch {
    return { _status: 502, error: 'model_failed', reason: 'The writing step did not answer. Try again in a minute.' };
  } finally {
    await releasePlatformSpend(deps.pool, held.hold);
  }
  let out;
  try { out = JSON.parse(String(body?.choices?.[0]?.message?.content ?? '').replace(/^```(json)?|```$/gm, '').trim()); } catch { out = null; }
  if (!out) return { _status: 502, error: 'model_failed', reason: 'The writing step did not answer. Try again in a minute.' };
  // Review #1465 (7): an answer with none of the fields asked for is no text, never "a claim your site never makes".
  if (!fields.some((f) => String(out?.[f] ?? '').trim())) return { _status: 502, error: 'model_failed', reason: 'The writer returned no text, so nothing was saved. Try again.' };

  // Through the gate against the page's own words; a field that fails is not saved.
  const gated = {
    title: fields.includes('title') ? gateLine(out.title, own) : null,
    meta: fields.includes('meta') ? gateDraft({ meta: String(out.meta ?? '') }, own).meta : null,
    h1: fields.includes('h1') ? gateLine(out.h1, own) : null,
  };
  if (!gated.title && !gated.meta && !gated.h1) return notGrounded(fields.map((f) => [out[f], f !== 'meta']), own);
  const [d] = await deps.q(
    `insert into seo_drafts (workspace_id, page_url, title, meta, h1, source_kind, source_ref, why)
     values ($1, $2, coalesce($3, ''), coalesce($4, ''), coalesce($5, ''), 'fix', $6, $7)
     on conflict (workspace_id, source_kind, source_ref) do update
       set title = excluded.title, meta = excluded.meta, h1 = excluded.h1, why = excluded.why, status = 'draft', updated_at = now()
     returning id`,
    [ws, pageUrl, gated.title, gated.meta, gated.h1, `${issueTitle} — ${pageUrl}`.slice(0, 400), JSON.stringify([issueTitle])]);
  const fieldsWritten = Object.keys(gated).filter((k) => gated[k]);
  // CVL-388 (owner 2026-10-22): the words come back, so the drawer shows the fix where it was asked for.
  return { ok: true, draftId: d.id, fields: fieldsWritten, written: Object.fromEntries(fieldsWritten.map((k) => [k, gated[k]])) };
}

const listed = (w) => (w.length === 1 ? w[0] : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);

/**
 * CVL-388 (owner 2026-10-22: "comes back 'not accurate' and then nothing happens"): a refusal says what the gate
 * could not find on the page, so the next step is clear. Review #1465 (8): the reason comes from the rule that
 * refused, judged as the gate judged it — meta (gateDraft): the writer talking about its instructions, a
 * [Fill in: …] gap, or each sentence on its own; title and H1 (gateLine): a gap, or the line as a heading.
 * Neither gate has a length rule: length is asked of the writer and shown in the drawer, never a refusal.
 */
const META_TALK = 'The writer talked about its instructions instead of the page, so nothing was saved.';
const SLOT = 'The writer left a gap for you to fill in, so nothing was saved.';
/** @param {[unknown, boolean][]} lines what was written, each with whether it is a heading (title, H1) */
function notGrounded(lines, own) {
  const words = [];
  let kind = null;
  for (const [text, heading] of lines) {
    const line = String(text ?? '').trim();
    if (!line) continue;
    if (!heading && isMetaTalk(line)) { kind ??= 'meta-talk'; continue; }
    if (/\[Fill in:/i.test(line)) { kind ??= 'slot'; continue; }
    for (const s of heading ? [line] : sentences(line.replace(FILL_RE, ''))) {
      const g = gateSentence(s, own, { heading });
      if (g.ok) continue;
      if (g.tokens) words.push(...g.tokens.filter((t) => !words.includes(t)));
      else kind ??= g.kind;
    }
  }
  const named = words.length > 0 && !kind;
  const reason = kind === 'meta-talk' ? META_TALK : kind === 'slot' ? SLOT
    : named ? `It named ${listed(words.slice(0, 4))}, which this page does not mention, so nothing was saved.`
      : `It used ${GATE_REASON[kind] ?? GATE_REASON.claim}, so nothing was saved.`;
  return { _status: 422, error: 'not_grounded', reason, ...(named ? { words: words.slice(0, 4) } : {}) };
}
