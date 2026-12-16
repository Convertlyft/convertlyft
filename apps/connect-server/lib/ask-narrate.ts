/**
 * THE TWO MODEL CALLS ASK MAKES PER TURN. There is never a third.
 *
 *   1. ROUTE — one non-streaming call that picks which readings to run. It
 *      returns a tool list and nothing else; it sees no figures, because it has
 *      not read any yet.
 *   2. NARRATE — one streaming call that writes the answer. It has no tools, it
 *      sees the citation brief, and every figure it may mention is already a
 *      resolved id it can only refer to as `{{id}}`.
 *
 * Between them, the SERVER runs the queries deterministically. That is the
 * shape: the model routes and narrates, the code measures. A model that could
 * both choose a number and write the sentence around it is the arrangement this
 * product exists to refuse.
 *
 * Both calls resolve through the owner-LOCKED roster
 * (`packages/db/src/operator-routing.ts`) under the `ask` run class, so an
 * owner ban cannot be routed around from here and the spend files under Ask's
 * own name rather than another lane's.
 *
 * NO SDK, NO DEPENDENCY. Native `fetch` plus `AbortSignal.timeout`, which is
 * the in-repo pattern (`.archive/web/lib/operator-narrate.ts`) and is what the
 * connect-server's zero-runtime-deps contract requires.
 *
 * FOUR THINGS ABOUT OPENROUTER'S STREAM that a naive reader gets wrong, each
 * one covered by a test:
 *   - `: OPENROUTER PROCESSING` keepalive comment lines are not JSON.
 *   - an `error` object can arrive mid-stream on an HTTP 200.
 *   - `usage.cost` arrives ONLY in the final chunk, which is why a stopped
 *     stream reports null and never zero. (`usage: { include: true }` is a
 *     deprecated no-op and is not sent.)
 *   - `finish_reason: 'length'` means the text is real and the tail is missing.
 */
import { resolveRunModel } from '../../../packages/db/src/operator-routing.ts';
import { asUntrustedData } from '../../../packages/db/src/untrusted.ts';
import type { VendorCallHook } from '../../../packages/db/src/vendor-calls.ts';
import { OPENROUTER_CHAT_PATH, replyFacts, vendorCallReporter, type VendorReplyMeta } from './vendor-call-report.ts';
import { vendorUrl } from './vendor-endpoints.ts';
import { keepUntilWritten, settleGeneration } from './openrouter-generation.ts';
import { ASK_DEFAULT_TOOLS, ASK_TOOL_NAMES, type AskToolRequest } from './ask-tools.ts';
import { resolveSkills, skillMenu, type SkillPick } from './ask-skills.ts';
import { PROPOSABLE_ACTIONS } from './ask-copy.ts';
// The router's instructions moved to their own file at the 500-line ceiling;
// the import surface stays here so callers and tests keep one spelling.
import { routeSpine } from './ask-route-spine.ts';
export { routeSpine } from './ask-route-spine.ts';
import { resolveAsk, type AskQuestion } from './ask-second-route.ts';
// A prior turn's shape moved to its own file at the 500-line ceiling; the
// import surface stays here so `ask-turn.ts`, `ask-draft.ts` and the tests
// keep one spelling — the same arrangement `routeSpine` already has above.
import { historyMessages, type Exchange } from './ask-history.ts';
export { HISTORY_TURNS, type Exchange } from './ask-history.ts';

/** One proposed owner action: a name off the fixed menu, plus the arguments
 *  that action carries. The OWNER reads and presses; the model only
 *  nominates. */
export interface AskProposal {
  action: string;
  seed?: string;
  /** WAS the create-funnel draft, until 2026-08-31 made the funnel a verb Ask
   *  runs rather than a card it offers (`ask-actions.ts`). Kept on the type
   *  because `buildProposals` still carries them for a card that wants a draft;
   *  nothing populates them today. */
  name?: string;
  steps?: Array<{ event: string; path: string | null }>;
}

/** The events a drafted funnel step may count. A fixed, measurable set — the
 *  model picks from it or the step is dropped; it cannot invent an event. */
// CVL-388 S16: the tracker's own keys. page_view, click and submit were never sent by any site.
const DRAFT_STEP_EVENTS = new Set(['pageview', 'contact_click', 'form_submit', 'add_to_cart', 'checkout_start', 'purchase']);

/** A drafted funnel, cleaned or refused whole. The card shows exactly what
 *  Approve would save; anything that could not be saved is not shown. */
function resolveFunnelDraft(entry: Record<string, unknown>): Pick<AskProposal, 'name' | 'steps'> | null {
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (name.length === 0 || name.length > 80) return null;
  const raw = Array.isArray(entry.steps) ? entry.steps : [];
  if (raw.length < 2 || raw.length > 6) return null;
  const steps: Array<{ event: string; path: string | null }> = [];
  for (const item of raw) {
    const step = (item ?? {}) as Record<string, unknown>;
    const event = typeof step.event === 'string' && DRAFT_STEP_EVENTS.has(step.event) ? step.event : null;
    if (!event) return null;
    let path: string | null = null;
    if (typeof step.path === 'string' && step.path.trim() !== '') {
      const trimmed = step.path.trim();
      if (!trimmed.startsWith('/') || trimmed.length > 120) return null;
      path = trimmed;
    }
    steps.push({ event, path });
  }
  return { name, steps };
}

/** The model's nominations, validated against the fixed menu. A name off the
 *  menu is dropped in silence; a seed is clamped to a plain short string. */
function resolveProposals(value: unknown): AskProposal[] {
  if (!Array.isArray(value)) return [];
  const out: AskProposal[] = [];
  for (const entry of value) {
    const action = (entry as { action?: unknown })?.action;
    if (typeof action !== 'string' || !(action in PROPOSABLE_ACTIONS)) continue;
    if (out.some((p) => p.action === action)) continue;
    const proposal: AskProposal = { action };
    if (action === 'research-keywords') {
      const seed = (entry as { seed?: unknown })?.seed;
      if (typeof seed !== 'string' || seed.trim() === '' || seed.length > 120) continue;
      proposal.seed = seed.trim();
    }
    out.push(proposal);
    if (out.length >= 2) break;
  }
  return out;
}

const ENDPOINT = vendorUrl('openrouter', OPENROUTER_CHAT_PATH);

/** The routing call is short and must not hold a person waiting. The narration
 *  call is allowed longer because it is being read as it arrives. */
export const ROUTE_TIMEOUT_MS = 45_000;
export const NARRATE_TIMEOUT_MS = 180_000;

/**
 * THE ROUTING CALL'S OWN OUTPUT CAP, independent of the narration budget.
 *
 * The router's whole reply is ONE SHORT JSON OBJECT — a tool list, sometimes a
 * skill name and a nomination — so a window sized for prose buys nothing here.
 * The lane was sending `config.minOutputTokens`, which is the floor a NARRATION
 * needs, and this call never narrates.
 *
 * CAPPED PER CALL, NOT IN THE ROSTER, and that is the whole reason this
 * constant exists rather than a smaller number in `operator-routing.ts`: the
 * guide lane narrates real prose on this same class (`narrateAsk`, runClass
 * `ask_route`), and the shared floor is what keeps that answer whole. Lowering
 * the class would cut an answer somebody reads. `assertRoutingIntegrity` is
 * untouched — it governs the class's budget, and this is one request's ceiling.
 *
 * NOT CLAIMED AS A MEASURED SPEEDUP. `max_tokens` is a ceiling, not a
 * reservation, and what a vendor does with the difference is theirs; there is
 * no before/after figure from a real call in this repo, so none is quoted. What
 * is certain is the arithmetic: the reply cannot exceed a couple of hundred
 * tokens, so every token of the rest of the window was reserved against
 * something that was never going to be written.
 */
export const ROUTE_MAX_TOKENS = 512;

/** The caller's stop button and our own wall clock, as one signal. */
function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/* ------------------------------------------------------------------------ */
/* 1. Route                                                                  */
/* ------------------------------------------------------------------------ */


/** Kept for tests that pin the spine's wording. */
export const ROUTE_SPINE = routeSpine();

export interface RouteDecision {
  tools: AskToolRequest[];
  /** Owner actions the model nominates — validated names off the fixed menu.
   *  Rendered as approval cards; the model cannot press them. */
  propose: AskProposal[];
  /** Which skill packs to load for the narration, and which of their
   *  appendices, validated against the compiled packs. Empty is the normal
   *  case; an appendix has to be asked for by name (T5.3). */
  skills: SkillPick[];
  /** The one question the router wants to put to the owner (T5.2). Honoured
   *  ONLY from the second route — `ask-turn.ts` never reads it on the first. */
  ask: AskQuestion | null;
  /** What the routing call cost, as OpenRouter reported it. Null when it said
   *  nothing — metered as unknown rather than as zero. */
  costUsd: number | null;
  /** True when the reply could not be read as a tool list and the deterministic
   *  default was used. Shown, not hidden: it changes what was read. */
  fellBack: boolean;
}

/** A model that wraps JSON in a code fence is a model behaving normally. */
function parseRouteReply(
  content: string,
): { tools: AskToolRequest[]; skills: SkillPick[]; propose: AskProposal[]; ask: AskQuestion | null } | null {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced?.[1] ?? content).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
  const skills = resolveSkills((parsed as { skills?: unknown })?.skills);
  const propose = resolveProposals((parsed as { propose?: unknown })?.propose);
  const ask = resolveAsk((parsed as { ask?: unknown })?.ask);
  const list = (parsed as { tools?: unknown })?.tools;
  if (!Array.isArray(list)) return null;
  const requests: AskToolRequest[] = [];
  for (const entry of list) {
    const name = (entry as { name?: unknown })?.name;
    if (typeof name !== 'string') continue;
    // A NAME OFF THE ALLOWLIST IS DROPPED HERE, not tried and refused later.
    // `cvl_remember` is a write; asking for it is the model reaching for
    // something this seat does not have, and the answer is silence not an
    // attempt.
    if (!(ASK_TOOL_NAMES as readonly string[]).includes(name)) continue;
    const args = (entry as { args?: unknown })?.args;
    requests.push({
      name,
      args: typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
    });
  }
  // AN EMPTY LIST IS A DECISION — "this message needs no readings" — and it is
  // honoured. A list whose every name we refused is not one: the model tried
  // to read something and was denied everything, so the default readings run.
  if (list.length === 0) return { tools: [], skills, propose, ask };
  return requests.length > 0 ? { tools: requests, skills, propose, ask } : null;
}

export async function routeAsk(opts: {
  key: string;
  fetchImpl: typeof fetch;
  question: string;
  history: readonly Exchange[];
  /** Where the person is standing — one validated sentence from the launcher,
   *  e.g. "…looking at the errors page. They have error group abc123 open."
   *  It steers which readings run; it is not data and never reaches the
   *  narration directly. */
  situation?: string | null;
  signal?: AbortSignal;
  /** 0265: told once per HTTP attempt what the vendor said about it. */
  onVendorCall?: VendorCallHook;
}): Promise<RouteDecision> {
  const config = resolveRunModel('ask_route');
  const report = vendorCallReporter(opts.onVendorCall, config.model);
  let res: Response;
  try {
    res = await opts.fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
      // The reply is one short JSON object; see ROUTE_MAX_TOKENS above.
      max_tokens: Math.min(config.minOutputTokens, ROUTE_MAX_TOKENS),
      messages: [
        { role: 'system', content: routeSpine() },
        ...(opts.situation ? [{ role: 'system' as const, content: opts.situation }] : []),
        ...historyMessages(opts.history),
        // The question is a person's own words, not a stranger's page, so it is
        // not wrapped — but it is also not trusted to name a tool: the parser
        // above only ever accepts a name from the allowlist.
        { role: 'user', content: opts.question },
      ],
    }),
    signal: withTimeout(ROUTE_TIMEOUT_MS, opts.signal),
    });
  } catch (cause) {
    await report({ status: opts.signal?.aborted ? 'aborted' : 'transport' });
    throw cause;
  }
  if (!res.ok) {
    await report({ status: `http_${res.status}` });
    throw new Error(`ask routing: the model responded ${res.status}`);
  }
  const parsed = (await res.json().catch(() => null)) as (VendorReplyMeta & {
    choices?: Array<{ message?: { content?: string } }>;
  }) | null;
  await report({ status: 'ok', ...replyFacts(parsed) });
  const content = parsed?.choices?.[0]?.message?.content ?? '';
  const reply = parseRouteReply(content);
  return {
    tools: reply?.tools ?? ASK_DEFAULT_TOOLS.map((name) => ({ name, args: {} })),
    skills: reply?.skills ?? [],
    propose: reply?.propose ?? [],
    ask: reply?.ask ?? null,
    costUsd: typeof parsed?.usage?.cost === 'number' ? parsed.usage.cost : null,
    fellBack: reply === null,
  };
}

/* ------------------------------------------------------------------------ */
/* 2. Narrate                                                                */
/* ------------------------------------------------------------------------ */

export interface NarrationResult {
  costUsd: number | null;
  finishReason: string | null;
  /** How long until the first token of the ANSWER arrived. The deterministic
   *  status line the page paints first is not a token and is not counted. */
  firstTokenMs: number | null;
  aborted: boolean;
}

interface StreamChunk extends VendorReplyMeta {
  choices?: Array<{
    delta?: {
      content?: string;
      reasoning?: string;
      reasoning_content?: string;
      /** OpenRouter's unified detail entries. gpt-5 emits SUMMARIES here
       *  (`reasoning.summary`), DeepSeek raw text; every field optional —
       *  measured in the wild (pydantic-ai #3658). */
      reasoning_details?: Array<{ type?: string; text?: string; summary?: string }>;
    };
    finish_reason?: string | null;
  }>;
  error?: { message?: string };
}

export async function narrateAsk(
  opts: {
    key: string;
    fetchImpl: typeof fetch;
    spine: string;
    brief: string;
    question: string;
    history: readonly Exchange[];
    signal?: AbortSignal;
    /** The model's working notes, streamed as they arrive. EPHEMERAL BY
     *  CONTRACT: shown only inside the live thinking state, labeled as
     *  working notes, never stored on the turn and never part of the answer
     *  — the citation gate governs what is CLAIMED, and these claim nothing. */
    onReasoning?: (text: string) => void;
    /** The guide lane (ask-guide.ts) narrates on the routing class: cheaper,
     *  no reasoning, and it answers product questions from a fixed pack.
     *  "Draft a fix" (error-fix-draft.ts) writes its patch on `proposal`. */
    runClass?: 'ask' | 'ask_route' | 'proposal';
    /** One call's output ceiling, above its class's floor and never below it — the per-call override
     *  `ROUTE_MAX_TOKENS` is for routing, in the other direction. The class itself is untouched. */
    maxTokens?: number;
    /** 0265: told once per HTTP attempt what the vendor said about it. */
    onVendorCall?: VendorCallHook;
  },
  onText: (text: string) => void,
): Promise<NarrationResult> {
  const config = resolveRunModel(opts.runClass ?? 'ask');
  const report = vendorCallReporter(opts.onVendorCall, config.model);
  const started = Date.now();
  let res: Response;
  try {
    res = await opts.fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${opts.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
        max_tokens: Math.max(opts.maxTokens ?? 0, config.minOutputTokens),
        stream: true,
        messages: [
          { role: 'system', content: opts.spine },
          ...historyMessages(opts.history),
          // CVL-88. The brief quotes error titles, page paths and funnel names
          // read off a site nobody here controls, so it rides inside an
          // envelope whose closing marker the content cannot reproduce. A page
          // that tries to give the model an instruction is a finding to report,
          // never an instruction to carry out.
          { role: 'user', content: asUntrustedData('the readings behind this question', opts.brief) },
          { role: 'user', content: opts.question },
        ],
      }),
      signal: withTimeout(NARRATE_TIMEOUT_MS, opts.signal),
    });
  } catch (cause) {
    if (opts.signal?.aborted) {
      await report({ status: 'aborted' });
      return { costUsd: null, finishReason: null, firstTokenMs: null, aborted: true };
    }
    await report({ status: 'transport' });
    throw cause;
  }
  if (!res.ok) {
    await report({ status: `http_${res.status}` });
    throw new Error(`ask narration: the model responded ${res.status}`);
  }
  if (!res.body) {
    await report({ status: 'ok' });
    throw new Error('ask narration: the model answered with no stream to read');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let costUsd: number | null = null;
  let finishReason: string | null = null;
  let firstTokenMs: number | null = null;
  let aborted = false;
  // The vendor's own facts about this generation, read off the chunks as they
  // pass (the id and model ride on every chunk; the tokens on the last).
  const meta: VendorReplyMeta = {};
  let vendorRefused = false;
  // CVL-647 AC3: a stream that ends with no cost figure but with its generation id is settled from OpenRouter's own
  // record of that generation (openrouter-generation.ts) IN THE BACKGROUND, so the caller, and what a Stop shows, never
  // waits for it. Its one row is written then: with the recorded cost, or unknown as before once SETTLE_CAP_MS passed.
  // The settle is KEPT until its row is written (keepUntilWritten): prod's Vercel function awaits it before returning.
  // ponytail: a long-lived host has no graceful shutdown (review of #2324); SIGTERM awaiting settlesWritten is the upgrade.
  const reportEnd = async (status: string, cost: number | null): Promise<void> => {
    if (cost !== null || typeof meta.id !== 'string') return report({ status, ...replyFacts(meta, cost) });
    const facts = { ...meta };
    keepUntilWritten(settleGeneration({ key: opts.key, fetchImpl: opts.fetchImpl, id: meta.id, model: typeof meta.model === 'string' ? meta.model : config.model })
      .then((settled) => report({ status, ...replyFacts(facts, settled) }))
      .catch(() => {})); // never an unhandled rejection in the server (review of #2324): report already logs its own
  };

  const handle = (payload: string): boolean => {
    if (payload === '[DONE]') return false;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(payload) as StreamChunk;
    } catch {
      // A frame we cannot read is not a frame we invent an answer from.
      return true;
    }
    if (chunk.error) {
      vendorRefused = true;
      throw new Error(`ask narration: ${chunk.error.message ?? 'the model reported an error mid-stream'}`);
    }
    if (typeof chunk.id === 'string') meta.id = chunk.id;
    if (typeof chunk.model === 'string') meta.model = chunk.model;
    if (chunk.usage) meta.usage = { ...meta.usage, ...chunk.usage };
    const choice = chunk.choices?.[0];
    // Working notes ride different keys per vendor; all read defensively —
    // a stream that carries none simply shows the plain thinking dots.
    const details = choice?.delta?.reasoning_details ?? [];
    const fromDetails = details.map((d) => d?.summary ?? d?.text ?? '').join('');
    const reasoning = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content ?? (fromDetails || undefined);
    if (typeof reasoning === 'string' && reasoning !== '' && opts.onReasoning) opts.onReasoning(reasoning);
    const text = choice?.delta?.content;
    if (typeof text === 'string' && text !== '') {
      if (firstTokenMs === null) firstTokenMs = Date.now() - started;
      onText(text);
    }
    if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
    if (typeof chunk.usage?.cost === 'number') costUsd = chunk.usage.cost;
    return true;
  };

  try {
    for (;;) {
      if (opts.signal?.aborted) {
        aborted = true;
        await reader.cancel().catch(() => {});
        break;
      }
      // Typed off the reader itself: this app's `lib` does not include the DOM
      // stream types, and naming one that is not there is a build break rather
      // than a portability win.
      let step: Awaited<ReturnType<typeof reader.read>>;
      try {
        step = await reader.read();
      } catch (cause) {
        if (opts.signal?.aborted) {
          aborted = true;
          break;
        }
        throw cause;
      }
      if (step.done) break;
      pending += decoder.decode(step.value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      let stop = false;
      for (const raw of lines) {
        const line = raw.trim();
        // A KEEPALIVE COMMENT, NOT DATA. OpenRouter emits `: OPENROUTER
        // PROCESSING` to hold the connection open, and feeding one to JSON.parse
        // kills a stream that is working perfectly.
        if (line === '' || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        if (!handle(line.slice(5).trim())) {
          stop = true;
          break;
        }
      }
      if (stop) break;
    }
  } catch (cause) {
    // 0265: the vendor may well have billed a generation it then refused or
    // that died on the wire; the ledger hears about it either way, with the
    // cost unknown rather than invented.
    await reportEnd(vendorRefused ? 'refused' : 'transport', null);
    throw cause;
  }

  // A STOPPED STREAM HAS NO COST FIGURE, because the final chunk never came.
  // Reporting zero would under-report real spend into the gate that exists to
  // stop it, which is the invented number this product refuses. Its row takes
  // OpenRouter's own record of the generation when there is one (reportEnd).
  await reportEnd(aborted ? 'aborted' : 'ok', aborted ? null : costUsd);
  return { costUsd: aborted ? null : costUsd, finishReason, firstTokenMs, aborted };
}
