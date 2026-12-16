/**
 * CVL-86 S3b — the model-routing config registry: the CVL-85 amendment's
 * owner-LOCKED roster (2026-08-11, measured trial runs), encoded as config
 * the runtime injects — never hardcoded in skill text, exactly as the
 * amendment demands. Model names are spelled precisely as the owner pinned
 * them, as the VENDOR ids OpenRouter actually serves (`author/slug`). A bare
 * slug is not a model: `/chat/completions` answers 404, narrateRun does not
 * retry a 4xx, and the run fails on a name nobody changed. No adapter
 * normalizes these — the id here is the id sent.
 *
 *   *_weekly_report / proposal → openai/gpt-5, reasoning=low
 *                                          (6/6 honesty rubric, both operators)
 *   seo_nightly_digest                   → deepseek/deepseek-chat-v3.1
 *   paid_nightly_narration               → google/gemini-2.5-flash
 *   premium                              → anthropic/claude-fable-5 (premium only)
 *   ask                                  → openai/gpt-5, reasoning=low
 *                                          (the interactive Ask seat: one
 *                                          routing call + one narration call
 *                                          per turn. Added as a CLASS pointing
 *                                          at an already-locked MODEL — the
 *                                          roster itself is unchanged.)
 *
 *   Class names follow the CVL-109 PRD run taxonomy (paid nightly is
 *   NARRATION there); proposal is the S12 call class. `verdict` was one too
 *   and was DELETED 2026-08-31 — see the note above OPERATOR_MODEL_ROUTING.
 *
 *   BANS: anthropic/claude-sonnet-4.5 unsupervised (2/6 rubric) — may appear
 *   nowhere; google/gemini-2.5-flash barred from SEO classes (silent row
 *   drops, measured).
 *
 * assertRoutingIntegrity() re-proves the bans against the MAP itself — a
 * config edit that violates an owner ban is a boot-time explosion, not a
 * quiet reroute. assertOperatorBoot (operator-worker) calls it as part of
 * the one boot gate; resolveRunModel carries the premium gate at the only
 * place a class becomes a model.
 */

export type OperatorRunClass =
  | 'seo_nightly_digest'
  | 'paid_nightly_narration'
  | 'seo_weekly_report'
  | 'seo_scheduled_report'
  | 'paid_weekly_report'
  | 'proposal'
  | 'premium'
  | 'ask'
  | 'ask_route'
  | 'replay_summary'
  | 'site_review';

export interface RunModelConfig {
  model: string;
  reasoningEffort: 'low' | 'medium' | null;
  minOutputTokens: number;
  premiumOnly?: boolean;
}

/** The ≥4k minimum output budget (CVL-86 amendment #3): a starved output
 *  window truncates the honesty scaffolding first. */
export const MIN_RUN_OUTPUT_TOKENS = 4096;

/** Banned from ANY unsupervised run class (owner, 2/6 honesty rubric). */
export const UNSUPERVISED_BANNED_MODELS = ['anthropic/claude-sonnet-4.5'] as const;

/** Barred from SEO run classes (silent row drops, measured). Enforced as an
 *  ALLOWLIST — the model's only sanctioned slot in the roster is the paid
 *  digest, so any non-`paid_` class using it explodes; a blocklist keyed on
 *  `seo_` prefixes would let it slip onto proposal/report runs,
 *  which serve BOTH operators. */
export const SEO_BARRED_MODELS = ['google/gemini-2.5-flash'] as const;

/** May only ever appear on classes carrying premiumOnly (owner: "claude-
 *  fable-5 premium tier only"). */
export const PREMIUM_ONLY_MODELS = ['anthropic/claude-fable-5'] as const;

/**
 * `verdict` WAS HERE AND IS DELETED (2026-08-31, owner: "IGNORE VERDICTS no
 * More verdicts anywhere"). Deleted rather than renamed, so the concept cannot
 * return under a synonym — see `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` D16.
 *
 * It cost nothing to remove: the class was referenced by this table and by
 * nothing else. No worker resolved it, no run was ever scheduled against it. It
 * had become a lane with no traffic, which is the quietest kind of dead code —
 * it type-checks forever and reads as a live feature to anyone auditing the
 * roster.
 *
 * TWO OTHER THINGS IN THIS REPO ARE ALSO CALLED "verdict" AND ARE NOT THIS ONE:
 * the bold opening line every Ask answer carries (`ask-copy.ts`, the format
 * seven gauntlet rounds tuned), and `insights.verdict` with the SEO verdict
 * machinery behind it. Neither is touched here. Whether either should go is an
 * owner decision that has not been made, and folding them into this deletion
 * would have removed shipped features under cover of a routing cleanup.
 */
export const OPERATOR_MODEL_ROUTING: Record<OperatorRunClass, RunModelConfig> = {
  seo_nightly_digest: {
    model: 'deepseek/deepseek-chat-v3.1',
    reasoningEffort: null,
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  paid_nightly_narration: {
    model: 'google/gemini-2.5-flash',
    reasoningEffort: null,
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  seo_weekly_report: {
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  // S20 — the SCHEDULED weekly lane. Same model and effort as the report an
  // owner asks for by hand, because it is the same work; a separate class so
  // the two cannot attach to each other's run row on a Monday.
  seo_scheduled_report: {
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  paid_weekly_report: {
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  proposal: {
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  // E9 (SPEED-SCALE-BUILD) — "What to watch": a few sentences narrating one replay's counted
  // events. A CLASS pointing at an already-locked MODEL (the nightly digest's, the cheapest in
  // the roster), like `ask`; the roster itself is unchanged. Which model is the owner's call.
  replay_summary: {
    model: 'deepseek/deepseek-chat-v3.1',
    reasoningEffort: null,
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
  // CVL-519 S4 — the site review's words: one call per review, the items' counts put into plain words with
  // {{fact}} placeholders the server fills (scripts/site-reviews/writer.ts). A CLASS pointing at the report
  // lanes' already-locked model, like `ask`; its own lane so its spend reads as the reviews'. The owner's call.
  // CVL-583 v6 (owner, 30 Oct: B): the same model, now writing a whole part of the review per call (a page or three of
  // checked items) and the plan; gpt-5's reasoning counts toward max_tokens, so 4096 cut a part short.
  site_review: {
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: 16_000,
  },
  premium: {
    model: 'anthropic/claude-fable-5',
    reasoningEffort: null,
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
    premiumOnly: true,
  },
  /**
   * ASK — the interactive class, and the first one that is not a batch job.
   *
   * A NEW RUN CLASS, NOT A NEW MODEL. `openai/gpt-5` is already locked for
   * `verdict` and `proposal` by the same 2026-08-11 measured trial, so nothing
   * here contradicts an owner ban or a trial verdict — the roster is unchanged
   * and this entry only gives Ask a lane of its own. `assertRoutingIntegrity`
   * iterates the map, so the new class is covered with no new gate code.
   *
   * IT IS NOT ALLOWED TO REUSE `verdict`. Both of Ask's calls per turn — the
   * one that picks tools and the one that narrates — would then file their
   * spend and their latency under a lane that never ran, and the operator
   * budget the owner reads would be describing work nobody did. A separate
   * name is what keeps the two ledgers readable.
   *
   * The owner may re-point this at a different locked model without touching
   * any other class.
   */
  ask: {
    // EFFORT AND BUDGET MOVED AGAIN 2026-08-30, on a measurement. 'medium'
    // had arrived 2026-08-26 (owner: "doesn't seem as smart"), with the
    // shared 4,096 floor as the whole window — but on OpenRouter the
    // reasoning tokens count INSIDE max_tokens, and measured on staging
    // 2026-08-30 the site-plan turn spent 5,170 reasoning chars, answered
    // 376, finished `finish_reason: length` (stored truncated), first token
    // 14-45 s. The reasoning was eating the answer's room. So the lane gets
    // its own narration budget well above the floor and effort 'low' — the
    // MODEL stays exactly as the owner locked it.
    model: 'openai/gpt-5',
    reasoningEffort: 'low',
    minOutputTokens: 12_000,
  },
  /**
   * ASK'S ROUTING CALL — split from the narration 2026-08-26 for speed. It
   * picks tool names as JSON and writes no prose an owner reads. NOT the flash
   * model: assertRoutingIntegrity bars it from every non-paid class (silent
   * row drops, measured) and this class routes SEO readings. deepseek-chat is
   * the roster's other no-reasoning model, already sanctioned on the SEO
   * digest, and time-to-first-status still drops by the difference between a
   * reasoning call and a plain one.
   */
  ask_route: {
    model: 'deepseek/deepseek-chat-v3.1',
    reasoningEffort: null,
    minOutputTokens: MIN_RUN_OUTPUT_TOKENS,
  },
};

/** Resolve a run's model config. The premium gate lives HERE, at the only
 *  place a class becomes a model: a premiumOnly class without a premium
 *  tenant is a refusal, never a quiet downgrade or a quiet grant. */
export function resolveRunModel(
  runClass: OperatorRunClass,
  opts?: { premiumTenant?: boolean },
): RunModelConfig {
  const config = OPERATOR_MODEL_ROUTING[runClass];
  if (!config) throw new Error(`operator routing: unknown run class: ${String(runClass)}`);
  if (config.premiumOnly && !opts?.premiumTenant) {
    throw new Error(
      `operator routing: run class ${runClass} is premium tier only — ` +
        'this tenant is not premium',
    );
  }
  return config;
}

/** Boot-time re-proof of the owner's bans against the live map. */
export function assertRoutingIntegrity(
  routing: Record<string, RunModelConfig> = OPERATOR_MODEL_ROUTING,
): void {
  for (const [runClass, config] of Object.entries(routing)) {
    if ((UNSUPERVISED_BANNED_MODELS as readonly string[]).includes(config.model)) {
      throw new Error(
        `operator routing: ${config.model} is banned unsupervised (owner, 2/6 rubric) — ` +
          `run class ${runClass} may not use it`,
      );
    }
    if (
      !runClass.startsWith('paid_') &&
      (SEO_BARRED_MODELS as readonly string[]).includes(config.model)
    ) {
      throw new Error(
        `operator routing: ${config.model} is barred from SEO runs (silent row drops, ` +
          `measured) — its only sanctioned slot is the paid digest, not ${runClass}`,
      );
    }
    if (
      (PREMIUM_ONLY_MODELS as readonly string[]).includes(config.model) &&
      config.premiumOnly !== true
    ) {
      throw new Error(
        `operator routing: ${config.model} is premium tier only — run class ${runClass} ` +
          'must carry premiumOnly',
      );
    }
    if (config.minOutputTokens < MIN_RUN_OUTPUT_TOKENS) {
      throw new Error(
        `operator routing: run class ${runClass} output budget ${config.minOutputTokens} ` +
          `is under the ${MIN_RUN_OUTPUT_TOKENS} floor — a starved window truncates honesty first`,
      );
    }
  }
}
