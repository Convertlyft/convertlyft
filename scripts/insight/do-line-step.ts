// CVL-388 S12 — the weekly run's Do-line step: WORD each to-do-bound insight's playbook line for its page,
// CHECK it with Jev, store every check (claim_checks, 0395). A kind is shown only where S12b proved its floor
// (jev_floors, 0477); until then what the owner reads stays the playbook line, unchanged, and this run only
// gathers the shadow data S12b proves floors on. Platform cost, never the owner's credits: metered on the vendor ledger and logged per run (no spend cap, CVL-846 S40).
import type { PgDriver } from '../../packages/db/src/driver';
import {
  checkDoLine, CLAIM_KINDS, DO_LINE_FLOOR, DO_WORD_PROMPT_VERSION, type ClaimLabel, type DoFacts,
} from '../../packages/db/src/insight/do-line';
import { liveFloors, type Versions } from '../../packages/db/src/insight/jev-floors';
import { recordClaimChecks } from '../../packages/db/src/insight/claim-checks';
import { asUntrustedData } from '../../packages/db/src/untrusted';
import { readSiteType } from '../../packages/db/src/page-types/site-type';
import { askClosed, JEV_MODEL } from '../../apps/connect-server/lib/jev';
import { recordVendorCall } from '../../apps/web/vendor-calls.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as scripts/insight/seo-digest.ts imports it).
import { crawlRows } from '../../apps/web/seo-audit-rows.mjs';

/** At most this many lines a run, the To do list's top (research/jev.md §5: "cap 20 open"). No spend cap (CVL-846 S40,
 *  owner 8 Nov: "remove cap please"): every cost is metered on the vendor ledger instead. */
const MAX_LINES = 20;
export const DO_WORD_MODEL = 'google/gemini-2.5-flash';

type Word = (playbook: string, facts: DoFacts) => Promise<{ text: string; costUsd: number; model: string }>;
/** R-S4-A01: Jev's own answer, confidence and probabilities for the vendor ledger row (null when it sent none). */
type AnswerMeta = { answer: string | null; confidence: number | null; probabilities: Record<string, number> | null };
type Ask = (claim: string, facts: DoFacts) => Promise<{ label: ClaimLabel; confidence: number; costUsd: number; meta?: AnswerMeta }>;
type Env = Record<string, string | undefined>;

const QUESTION = 'Do the numbers and names in `facts` support `claim`?';
const OPTIONS: Record<ClaimLabel, string> = {
  supported: '`facts` state it, or it follows directly from one comparison in `facts`. Not for a claim that adds a cause, a promise or a number not in `facts`.',
  contradicted: '`facts` say the opposite or a different value. Not for something `facts` say nothing about.',
  not_in_facts: '`facts` hold nothing about it, e.g. "because the button is hidden". Not for a restated number.',
  unclear: 'the claim is too vague to check. Not for a claim `facts` can settle.',
};

/** Jev, one closed question per claim (K1's question and options, scripts/jev/do-check-jev.mjs). */
export function jevAsk(env: Env): Ask {
  return async (claim, facts) => {
    let meta: Partial<AnswerMeta> = {};
    let costUsd = 0;
    const label = await askClosed(QUESTION, { facts, claim }, Object.keys(OPTIONS) as ClaimLabel[], {
      env, onCall: (f) => { meta = (f.meta as typeof meta) ?? {}; costUsd = typeof f.costUsd === 'number' ? f.costUsd : 0; },
    }, OPTIONS);
    if (!label) throw new Error('jev did not answer');
    return {
      label, confidence: Number(meta.confidence ?? 0), costUsd,
      meta: { answer: meta.answer ?? label, confidence: meta.confidence ?? null, probabilities: meta.probabilities ?? null },
    };
  };
}

/** The page's own words go in fenced as untrusted data, never inside the facts the model may follow (pp1050 c). */
export function userContent(playbook: string, facts: DoFacts): string {
  const { page, ...rest } = facts as DoFacts & { page?: { excerpt?: string } };
  const json = JSON.stringify({ action: playbook, facts: rest });
  return page?.excerpt ? `${json}\n\n${asUntrustedData('the page\'s own text', page.excerpt)}` : json;
}

/** The wording model (OpenRouter): the playbook line said for this page, using only the facts' numbers. */
export function openRouterWord(env: Env, fetchImpl: typeof fetch = fetch): Word {
  return async (playbook, facts) => {
    const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: DO_WORD_MODEL,
        temperature: 0,
        max_tokens: 120,
        messages: [
          { role: 'system', content: 'You write one or two short sentences for a website owner: what to change on this page and why, in plain words. Use only numbers and names that appear in the facts; add no cause, promise or number of your own. No jargon, no markdown.' },
          { role: 'user', content: userContent(playbook, facts) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`openrouter ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { cost?: number }; model?: string };
    return { text: String(body.choices?.[0]?.message?.content ?? '').trim(), costUsd: Number(body.usage?.cost ?? 0), model: body.model ?? DO_WORD_MODEL };
  };
}

type Row = {
  stable_key: string; rule_id: string; do_text: string; skill_ref: string | null; lever: unknown; comparison: unknown;
  at_stake: unknown; metric_name: string | null; metric_value: number | null; denominator: number | null; rate: number | null;
};

/** Page text in the facts is the page's own words: fenced and cut short (research/jev.md §6.4, injection). */
const EXCERPT_MAX = 600;

/**
 * The page text of the site's newest finished full crawl, by path (pageFacts.mainText), read once per run
 * from our own crawler. Null when there is no such crawl or the crawler does not answer: the line is then
 * worded from the numbers alone.
 */
export function newestCrawlText(db: PgDriver, env: Env, ws: string): (path: string) => Promise<string | null> {
  let byPath: Promise<Map<string, string>> | null = null;
  const load = async () => {
    const [run] = await db.query<{ provider: string; task_id: string | null; pages: unknown; summary: unknown }>(
      `select provider, task_id, pages, summary from seo_audit_runs where workspace_id = $1 and status = 'done' and source <> 'list'
        order by finished_at desc nulls last limit 1`, [ws]);
    const out = new Map<string, string>();
    if (!run) return out;
    const { rows } = await crawlRows(env, ws, run).catch(() => ({ rows: [] as unknown[] }));
    for (const r of rows as { url?: string; pageFacts?: { mainText?: string } }[]) {
      const text = r?.pageFacts?.mainText;
      if (!r?.url || !text) continue;
      try { out.set(new URL(r.url).pathname, text); } catch { /* not an address */ }
    }
    return out;
  };
  return async (path) => (await (byPath ??= load())).get(path) ?? null;
}

/** The facts a Do line is checked against: the insight's own stored contract, numbers as we computed them. */
function factsOf(r: Row, excerpt: string | null): DoFacts {
  return {
    ...(excerpt ? { page: { excerpt: excerpt.slice(0, EXCERPT_MAX) } } : {}),
    finding: { rule: r.rule_id, lever: r.lever },
    metric: { name: r.metric_name, results: r.metric_value, visits: r.denominator, rate: r.rate },
    comparison: r.comparison,
    at_stake: r.at_stake,
    action: { playbook: r.skill_ref, line: r.do_text },
  };
}

export async function doLineStep(
  db: PgDriver,
  ws: string,
  o: {
    env?: Env; word?: Word; ask?: Ask; log?: (fields: Record<string, unknown>) => void;
    meter?: (call: Parameters<typeof recordVendorCall>[1]) => Promise<unknown>;
    /** The page's own text by path (default: the newest crawl's, read once). */
    pageText?: (path: string) => Promise<string | null>;
    /** S12b: the versions this run checks under (default: this checkout's, scripts/insight/versions.ts). */
    versions?: Versions;
  } = {},
): Promise<{ lines: number; shown: number; costUsd: number; skipped?: 'no_keys' }> {
  const env = o.env ?? process.env;
  const log = o.log ?? ((f) => console.log(JSON.stringify({ level: 'info', ...f })));
  if (!env.TYPESAFE_API_KEY || !env.OPENROUTER_API_KEY) return { lines: 0, shown: 0, costUsd: 0, skipped: 'no_keys' };
  const word = o.word ?? openRouterWord(env);
  const pageText = o.pageText ?? newestCrawlText(db, env, ws);
  // Platform spend on the vendor ledger, absorbed (billedTo convertlyft): never an owner's credits.
  const meter = o.meter ?? ((call) => recordVendorCall(db, call));
  const ask = o.ask ?? jevAsk(env);
  const site = (await readSiteType(db, ws).catch(() => null))?.type ?? null;
  // S12b: a kind is shown only where jev_floors proved it for this language, site type and today's versions.
  const versions = o.versions ?? (await import('./versions')).currentVersions();
  const floors = await liveFloors(db, 'en', site, versions).catch(() => ({}));
  const switches = Object.fromEntries(CLAIM_KINDS.map((k) => [k, k in floors]));
  const rows = await db.query<Row>(
    `select stable_key, rule_id, do_text, skill_ref, lever, comparison, at_stake, metric_name,
            metric_value::float8 metric_value, denominator::float8 denominator, rate::float8 rate
       from insights where workspace_id = $1 and status = 'open' and gate_shown is not false and do_text is not null and lever is not null
      order by rank nulls last, stable_key limit ${MAX_LINES}`, [ws]);
  let costUsd = 0;
  let lines = 0;
  let shown = 0;
  for (const r of rows) {
    let lineCost = 0;
    let wordCost = 0;
    let checkCost = 0;
    const answers: AnswerMeta[] = [];
    let model = DO_WORD_MODEL;
    const lever = r.lever as { kind?: string; subject?: string } | null;
    const excerpt = lever?.kind === 'page' && lever.subject ? await pageText(lever.subject).catch(() => null) : null;
    const facts = factsOf(r, excerpt);
    const out = await checkDoLine({
      playbook: r.do_text,
      facts,
      word: async (p, f) => { const w = await word(p, f); lineCost += w.costUsd; wordCost += w.costUsd; model = w.model; return w.text; },
      ask: async (c, f) => { const a = await ask(c, f); lineCost += a.costUsd; checkCost += a.costUsd;
        answers.push(a.meta ?? { answer: a.label, confidence: a.confidence, probabilities: null });
        return { label: a.label, confidence: a.confidence }; },
      switches,
      floor: DO_LINE_FLOOR,
      floors,
    });
    costUsd += lineCost;
    lines++;
    if (wordCost > 0) await meter({ workspaceId: ws, vendor: 'openrouter', feature: 'do-line', actionKind: 'do-wording', billedTo: 'convertlyft', costUsd: wordCost, modelRequested: DO_WORD_MODEL });
    if (checkCost > 0) await meter({ workspaceId: ws, vendor: 'typesafe', feature: 'do-line', actionKind: 'jev-check', billedTo: 'convertlyft', costUsd: checkCost, costSource: 'estimated', modelRequested: JEV_MODEL, meta: { answers } });
    await recordClaimChecks(db, ws, {
      surface: 'do_line', ref: `insight:${r.stable_key}`, worded: out.worded, shown: out.source === 'jev_checked', reason: out.reason,
      language: 'en', siteType: site, wordModel: model, promptVersion: DO_WORD_PROMPT_VERSION, jevVersion: JEV_MODEL,
      floor: DO_LINE_FLOOR, costUsd: lineCost, checks: out.checks,
      facts, playbookVersion: versions.playbook, factsVersion: versions.facts,
    });
    // Shown only when S12b proved every kind in it (jev_floors): then the owner reads the worded line.
    if (out.source === 'jev_checked') {
      shown++;
      await db.exec(`update insights set do_text = $3 where workspace_id = $1 and stable_key = $2`, [ws, r.stable_key, out.text]);
    }
  }
  log({ message: 'do line checks', workspace: ws, lines, shown, cost_usd: costUsd });
  return { lines, shown, costUsd };
}
