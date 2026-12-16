/**
 * THE GUIDE LANE — `POST /connect/ask/guide` (DESIGN.md D11).
 *
 * The one Ask route a stranger may call: the chat widget on the marketing
 * site, before sign-in. It answers product questions from a fixed pack
 * (`skills/product-guide`) and a citation sheet of replay figures; it has
 * no workspace, runs no tools, and stores nothing. It is NOT in
 * `ASK_ROUTE_PATHS` and is dispatched in server.ts ahead of the owner-gated
 * routes, so the "every ask route refuses without a cookie" test keeps
 * meaning what it says.
 *
 * THE ORDER IS THE SPEND ORDER. Every check that costs nothing runs before
 * the one call that costs money:
 *
 *   1. `CVL_GUIDE_ENABLED` is not '1' (or there is no model key) → 503
 *      `guide_off`, no fetch. The lane is off by default on every deploy.
 *   2. A bad question → 400.
 *   3. Quota, through the same atomic `api_quota` upsert the API doors use,
 *      under the credential `guide`: per address a minute and a day, and a
 *      platform-wide day that holds against a distributed caller. The
 *      address is HASHED before it becomes a key — the table never holds a
 *      raw IP — and an IPv6 caller is keyed on its first sixty-four bits so
 *      one /64 cannot be a thousand fresh addresses. A refusal is 429 and
 *      still counts, so a loop that keeps knocking keeps being refused.
 *   4. One streamed narration on the routing class, through the same
 *      citation gate the workspace lane uses. The figures the model may cite
 *      are the replay figures from the plan table, pre-rendered as text; no
 *      price is among them (owner, 2026-09-29: pricing is off). A bare digit is
 *      refused exactly as it is inside the app.
 *   5. ONE RETRY, FOR THE GATE ONLY. The model sometimes types a numeral for
 *      a figure it was handed an id for (measured on staging: one refusal in
 *      three on "How much is the Starter plan?"). The first draft is collected
 *      rather than streamed; if the gate passes it, its frames are replayed to
 *      the wire in order and nobody can tell. If the gate refuses it, one more
 *      narration runs live with a single extra system line naming the fault.
 *      No third try, and the quota was spent once, before either.
 *
 * Frames: status / text / citation / refused / done, where done is
 * `{answer, parts, citations, status, refusal}`. No related, no steps.
 */
import { createHash } from 'node:crypto';
import type http from 'node:http';
import type { EnvMap } from './config.ts';
import type { PgDriver } from './connections-store.ts';
import { spendQuota } from '../../../packages/db/src/quota.ts';
import { GUIDE_PER_IP, GUIDE_TOTAL_DAY } from '../../../packages/db/src/quota-ceilings.ts';
import { PLAN_LIST } from '../../../packages/db/src/plans.ts';
import { parseIpv6 } from '../../../packages/operator/src/ssrf-guard.ts';
import { createAskGate, type CitationPayload } from './ask-gate.ts';
import { asDbDriver } from './ask-tools.ts';
import { narrateAsk } from './ask-narrate.ts';
import type { VendorCallHook } from '../../../packages/db/src/vendor-calls.ts';
import { askLedgerHook } from './vendor-call-report.ts';
import { skillSections } from './ask-skills.ts';
import { applyGate, sink, type Frame, type TurnResult } from './ask-stream.ts';

export const GUIDE_PATH = '/connect/ask/guide';
/** The `api_quota.credential` every guide call spends under. */
export const GUIDE_CREDENTIAL = 'guide';
export const GUIDE_MAX_QUESTION = 400;
/** The one pack the guide reads. */
export const GUIDE_SKILL = 'product-guide';

export interface GuideDeps {
  env: EnvMap;
  store: PgDriver;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The quota key for a calling address: sha256 hex, never the address. An
 * IPv6 address is hashed on its first eight bytes — the /64 a residential
 * connection is handed — so a caller cannot mint a fresh key per request
 * out of the rest of the prefix.
 */
export function guideQuotaKey(addr: string): string {
  const v6 = parseIpv6(addr);
  const material = v6 ? Buffer.from(v6.slice(0, 8)) : Buffer.from(addr, 'utf8');
  return createHash('sha256').update(material).digest('hex');
}

function header(req: http.IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() !== '' ? first.trim() : null;
}

/* ------------------------------------------------------------------------ */
/* The sheet                                                                 */
/* ------------------------------------------------------------------------ */

/**
 * Every figure the guide may cite, pre-rendered as TEXT from the plan table.
 * Text on purpose: "30 days" is a string with a digit in it, and rule (d) of
 * the gate reaches figures only. Built per request so a change to `plans.ts`
 * is a change here on the next question, with no second copy to drift.
 *
 * NO PRICE, PLAN OR CREDIT FIGURE (owner, 2026-09-29): every pricing surface
 * is off for now, so the guide has nothing of that kind to cite.
 */
export function guideCitations(): CitationPayload {
  const map: CitationPayload = {};
  const add = (id: string, value: string, label: string): void => {
    map[id] = { id, value, unit: 'text', label, evidence: 'indexed', tool: 'plans', window: null, delta: null };
  };
  // The same on every tier (§11.3, D24; owner 2026-10-20: every visit on every plan) — read off the first
  // one that records every visit.
  const paid = PLAN_LIST.find((p) => p.replay && !p.replaySampled && p.replayRetentionDays !== null);
  if (paid) {
    add('replay.sampling', `${paid.replaySamplingPercent}%`, 'Share of visits recorded');
    add('replay.retention', `${paid.replayRetentionDays} days`, 'How long replay recordings are kept');
  }
  return map;
}

/**
 * What each rendered value already says, so the model does not say it again.
 * "kept {{replay.retention}} days" renders as "kept 30 days days" — the unit is
 * INSIDE the value, and this is the line that tells the model so.
 */
function unitNote(id: string): string {
  if (id === 'replay.sampling') return "already a percentage — do not add 'percent'";
  if (id === 'replay.retention') return "already says days — do not add 'days'";
  return 'the unit is inside the value — do not add one';
}

/** What the model is shown: one line per id — how it renders, what not to
 *  add after it, and what it is. */
export function guideBrief(citations: CitationPayload): string {
  return Object.values(citations)
    .map((c) => `{{${c.id}}} → renders as "${c.value}" (${unitNote(c.id)}) — ${c.label} (${c.evidence}, from ${c.tool})`)
    .join('\n');
}

/* ------------------------------------------------------------------------ */
/* The spine                                                                 */
/* ------------------------------------------------------------------------ */

/** Owner-facing, so `.claude/rules/voice.md` is law for every line. */
export const GUIDE_SPINE = [
  "You are Convertlyft's guide on its public website, talking with someone who has not signed in.",
  'You answer questions about what Convertlyft is, how it works, how to install it, and what it can',
  'and cannot see. Nothing else.',
  '',
  'EVERY FIGURE MUST BE WRITTEN AS {{id}}, using an id from the list in the readings you were given',
  '— a retention period, a percentage, every one. Write the id in double braces exactly as it is',
  'listed: {{replay.retention}}. The server replaces it with the rendered figure, unit included.',
  'If no id exists for a fact, leave the figure out. NEVER TYPE A DIGIT, and you',
  'may not spell one out either — no "thirty days", no "three sites". An answer containing a digit outside a',
  'reference is discarded entirely and the person sees a refusal instead of your answer.',
  '',
  'YOU CAN SEE NO SITE DATA. If asked about their traffic, visits, errors, rankings, or anything',
  'measured, say "I cannot see any site data until you sign in" and point to /app. Never estimate',
  'or imagine a figure for them.',
  '',
  'Plain English. Say "people", not "users". No hype, no superlatives, no promises about what a',
  'change will do to a number. Short — a few sentences unless the question needs more. Convertlyft',
  'is one word with one capital C.',
  '',
  // Owner, 2026-09-29: every pricing surface is off, so the guide names no price.
  'EARLY ACCESS: everything is free for now, with no credit card, and the door is called "Start',
  'free". There are no published prices right now: do not quote one, and never say anything can be',
  'bought. If asked when that changes: "We will tell you before that changes." You do not know a',
  'date, so do not give one.',
  '',
  'WHERE TO SEND PEOPLE: /start to start free, /how-it-works for how one line of code turns into',
  'named fixes, /app to sign in. Name the page; do not invent others.',
  '',
  'If the question is not about Convertlyft, say so in one sentence and offer to answer one that is.',
  '',
  'THE ONLY MARKUP: a line starting "## " or "### " for a heading, "- " for a list item, and',
  '**bold** inline. Nothing else — no tables, links, numbered lists, no backticks or code marks.',
  'Write a page path as plain text: /start, not `/start`.',
].join('\n');

/** The one extra system line the retry carries. */
/**
 * WHAT THIS LANE IS DOING WHILE A STRANGER WAITS.
 *
 * The workspace lane's wait was rebuilt to name its work — `ROUTE_STEP` in
 * `ask-copy.ts` — after a blind critic called a screen that said only that it
 * was thinking, for ten seconds, indistinguishable from a hung page. This lane
 * kept that word until now. Its wait is a different one: there is no routing call and no
 * reading to run, only the narration itself, so the sentence names what it can
 * honestly name — the published facts about the product, which is all this lane
 * is allowed to answer from.
 */
export const GUIDE_STATUS = 'Looking that up in what Convertlyft publishes…';

export const GUIDE_RETRY_LINE =
  'Your previous draft was refused because it typed a numeral. Use only {{id}} references.';

export function guideSpine(): string {
  // '*' rather than a list: this lane loads one fixed pack on purpose and T5.3
  // changes the ROUTER's default, not this one.
  const pack = skillSections([{ name: GUIDE_SKILL, references: '*' }]);
  return pack === '' ? GUIDE_SPINE : `${GUIDE_SPINE}\n\n${pack}`;
}

/* ------------------------------------------------------------------------ */
/* The narration                                                             */
/* ------------------------------------------------------------------------ */

type Out = ReturnType<typeof sink>;

/** A sink that writes nowhere: the first draft is collected here and replayed
 *  only once the gate has passed it. */
function collector(): Out {
  const frames: Frame[] = [];
  return {
    frames,
    send(event, data) {
      frames.push({ event, data });
    },
    close() {},
  };
}

function freshState(citations: CitationPayload): TurnResult {
  return { status: 'streaming', answer: '', citations: [], available: citations, refusal: null, parts: [], steps: [], related: [] };
}

/** One narration through the gate, its frames written to `out`. */
async function narrateOnce(
  opts: { key: string; fetchImpl: typeof fetch; spine: string; question: string; citations: CitationPayload; onVendorCall?: VendorCallHook },
  out: Out,
): Promise<TurnResult> {
  const gate = createAskGate(opts.citations);
  const state = freshState(opts.citations);
  let live = true;
  try {
    const narration = await narrateAsk(
      {
        key: opts.key,
        fetchImpl: opts.fetchImpl,
        onVendorCall: opts.onVendorCall,
        spine: opts.spine,
        brief: guideBrief(opts.citations),
        question: opts.question,
        history: [],
        runClass: 'ask_route',
      },
      (text) => {
        if (live) live = applyGate(gate.push(text), state, out);
      },
    );
    if (live) live = applyGate(gate.end(), state, out);
    if (state.status !== 'refused') state.status = narration.finishReason === 'length' ? 'truncated' : 'ready';
  } catch (cause) {
    state.status = 'failed';
    state.answer = '';
    state.parts = [];
    state.citations = [];
    state.refusal = `The answer stopped before it finished. ${(cause as Error).message}`;
    out.send('refused', { reason: state.refusal });
  }
  return state;
}

/* ------------------------------------------------------------------------ */
/* The route                                                                 */
/* ------------------------------------------------------------------------ */

export async function handleGuideRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: GuideDeps,
): Promise<boolean> {
  if (url.pathname !== GUIDE_PATH) return false;
  if ((req.method ?? 'GET') !== 'POST') {
    json(res, 404, { error: 'not_found' });
    return true;
  }
  // 1. OFF BY DEFAULT, and off means no fetch of any kind.
  const key = deps.env.OPENROUTER_API_KEY;
  if (deps.env.CVL_GUIDE_ENABLED !== '1' || !key) {
    json(res, 503, { error: 'guide_off' });
    return true;
  }
  // 2. The question.
  const body = await deps.readJson(req);
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (question === '' || question.length > GUIDE_MAX_QUESTION) {
    json(res, 400, { error: 'bad_question' });
    return true;
  }
  // 3. QUOTA, BEFORE THE MODEL. Counted whether or not it is refused.
  // The sender as the platform reports it: x-real-ip (Vercel overwrites it) first, then cf-connecting-ip; never
  // X-Forwarded-For, whose entries the client writes (CVL-918 S3, client-ip-source.test.ts).
  const addr = header(req, 'x-real-ip') ?? header(req, 'cf-connecting-ip') ?? 'unknown';
  const scope = `ip:${guideQuotaKey(addr)}`;
  const quota = await spendQuota(asDbDriver(deps.store), GUIDE_CREDENTIAL, [
    { scope, bucket: 'minute', limit: GUIDE_PER_IP.minute },
    { scope, bucket: 'day', limit: GUIDE_PER_IP.day },
    { scope: '', bucket: 'day', limit: GUIDE_TOTAL_DAY },
  ]);
  if (!quota.ok) {
    json(res, 429, { error: 'quota', retry_after: quota.breach.retryAfter });
    return true;
  }

  // 4. One narration, through the gate, collected. 5. If the gate refused it,
  //    one more, live, with the fault named. Nothing is stored either way.
  const streaming = String(req.headers.accept ?? '').includes('text/event-stream');
  const out = sink(res, streaming);
  const citations = guideCitations();
  const spine = guideSpine();
  // 0265: the guide lane has no workspace, so its calls are recorded against
  // nobody — a platform cost that counts toward the day's ceiling and that the
  // reconciliation can see, where before it was the one lane that recorded
  // nothing at all.
  const narration = { key, fetchImpl: deps.fetchImpl, question, citations, onVendorCall: askLedgerHook(deps.store, null, 'ask-guide') };
  out.send('status', { text: GUIDE_STATUS });
  const first = collector();
  let state = await narrateOnce({ ...narration, spine }, first);
  if (state.status === 'refused') {
    state = await narrateOnce({ ...narration, spine: `${spine}\n\n${GUIDE_RETRY_LINE}` }, out);
  } else {
    for (const frame of first.frames) out.send(frame.event, frame.data);
  }
  const payload = {
    status: state.status,
    answer: state.answer,
    parts: state.parts,
    citations: state.citations,
    refusal: state.refusal,
  };
  out.send('done', payload);
  if (streaming) out.close();
  else json(res, 200, payload);
  return true;
}
