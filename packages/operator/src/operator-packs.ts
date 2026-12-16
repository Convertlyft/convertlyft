import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClaimedRunInfo } from '@convertlyft/db';
import type { ConnectProvider } from './connect-channels';

/**
 * The run-class wiring: which operator owns a class, what it reads, which
 * scripts it runs with which arguments, and what it owes an owner but cannot
 * measure yet.
 *
 * EXTRACTED FROM THE WORKER SO IT CAN BE PROVEN. scripts/operator-worker.ts
 * ends in `main()`, so importing it boots a worker — which is why four wiring
 * defects shipped unnoticed inside it:
 *
 *   1. the paid pack asked for a document called "probe" and the SEO pack for
 *      "serp", while operator-pull keys every doc by PROVIDER — `doc()` threw
 *      on every run, after the pull had spent the vendor calls;
 *   2. `spineFor` returned the SKILL.md PATH where narrateRun puts the system
 *      message, so the model was handed a filename instead of the operator's
 *      laws, refusal table and report skeleton;
 *   3. `paid_weekly_report` was a routed run class with no owner here, so it
 *      failed as "unknown run class";
 *   4. the paid pack ran capability_probe.py against the campaign-perf doc,
 *      a different contract entirely.
 *
 * Every export here is pure or takes its filesystem root as an argument, so
 * the tests assert the real wiring rather than a copy of it.
 */

export type OperatorSkill = 'cvl-conversion-operator' | 'cvl-conversion-operator';

/** Which operator owns a run class, and therefore whose tools/ it uses. */
export const OPERATOR_OF: Record<string, OperatorSkill> = {
  seo_nightly_digest: 'cvl-conversion-operator',
  seo_weekly_report: 'cvl-conversion-operator',
  seo_scheduled_report: 'cvl-conversion-operator',
  paid_nightly_narration: 'cvl-conversion-operator',
  paid_weekly_report: 'cvl-conversion-operator',
};

/**
 * The channels each run class reads. A class reads what it can defend a
 * claim with — never "everything connected", which would meter a tenant
 * for data the report never used.
 *
 * This is also the set of document names a pack may ask for: operatorPull
 * writes `docs[provider]`, so the provider name IS the document name.
 */
export const PROVIDERS_OF: Record<string, readonly ConnectProvider[]> = {
  seo_nightly_digest: ['google_search_console', 'google_analytics'],
  seo_weekly_report: ['google_search_console', 'google_analytics'],
  seo_scheduled_report: ['google_search_console', 'google_analytics'],
  paid_nightly_narration: ['google_ads'],
  paid_weekly_report: ['google_ads'],
};

/**
 * The compute pack per run class, in order, WITH each step's own arguments.
 *
 * The args are not a convention invented here — every script parses strict
 * `--name value` pairs via tools/_lib.py `parse_argv`, and an unknown or
 * missing one is a contract failure (exit 3). So a uniform arg set across a
 * pack would fail every step whose contract differs, which is most of them.
 *
 * `doc(name)` resolves to a file the pull layer's document was written to
 * for this run — the scripts are deterministic and read files, never the
 * network, so the worker materialises what it pulled and hands over paths.
 */
export interface PackStepSpec {
  file: string;
  args: (ctx: PackContext) => Record<string, string>;
}

export interface PackContext {
  run: ClaimedRunInfo;
  /** Absolute path to a pulled document, by provider name. */
  doc: (name: string) => string;
  /** Absolute path to this run's preflight config — `preflightConfig()`, as
   *  the worker wrote it into the per-run scratch. */
  config: string;
  /** The owning operator's reference/ directory. */
  reference: string;
  /** Per-tenant tracking depth and spend ceiling for this run. */
  depth: string;
  ceilingUsd: string;
  /** The click floor below which paid_math renders no rate (too_early). */
  floor: string;
}

/**
 * The paid read pack. Both paid classes share it: the weekly report is the
 * nightly read plus narration scope, not a different measurement, and two
 * copies would drift.
 *
 * capability_probe.py is NOT here. Its `--probe` contract is a customer +
 * campaigns + conversion_actions + lag_horizon record, and no pull produces
 * one: ads-client.ts has queries for campaign performance, click_view,
 * quality and customer context — none for conversion_action or campaign
 * primary_status. Handing it the campaign-perf doc earns a probe-assertion
 * exit 2 on every run, which reads to an owner like their account is
 * unreadable rather than like we have not built the pull.
 */
const PAID_READ_PACK: readonly PackStepSpec[] = [
  {
    file: 'check_fact_rot.py',
    // The paid copy takes --reference (a directory OR one .md file), unlike
    // the SEO copy's --facts. Same filename, different contract.
    args: (c) => ({ reference: c.reference, today: c.run.run_date }),
  },
  {
    file: 'paid_math.py',
    // The google_ads doc IS this script's --perf contract: adsCampaignPerfPull
    // emits {meta:{currency_code, account_tz, evidence}, rows:[{cost_micros,
    // clicks, impressions, conversions, conversions_value}]}, mirrored from
    // the pack's own fixtures (ads-client.ts:76-82).
    args: (c) => ({ perf: c.doc('google_ads'), floor: c.floor }),
  },
];

/**
 * Documents the WORKER materialises itself rather than pulling from a tenant
 * connector. They are producible — just not by anything that can appear in
 * PROVIDERS_OF, because PROVIDERS_OF is the connector list and these need no
 * tenant auth at all.
 *
 * `site_crawl` is the first: lib/site-crawl.ts fetches the tenant's own
 * robots.txt and a URL sample as Googlebot Smartphone. DataForSEO is the next
 * one that will land here for the same reason — it is CVL's own vendor, with
 * its own budget and ceiling, and it can never be a tenant connector either.
 */
export const SELF_PRODUCED_DOCS: readonly string[] = ['site_crawl'];

/**
 * ...and WHICH run types actually need each. This was a flat list, so every
 * run materialised `site_crawl` — a `paid_*` run fetched the tenant's
 * robots.txt, their sitemap and twenty of their pages over the network to
 * write a document no step in its pack reads. Cost and load on someone else's
 * server for nothing.
 */
export const SELF_PRODUCED_OF: Record<string, readonly string[]> = {
  seo_nightly_digest: ['site_crawl'],
  seo_weekly_report: ['site_crawl'],
  seo_scheduled_report: ['site_crawl'],
  paid_nightly_narration: [],
  paid_weekly_report: [],
};

/**
 * The SEO read pack.
 *
 * rank_batch.py is not wired: it takes `--serp <json path>` and nothing
 * produces a serp document. DataForSEO is CVL's own vendor, with its own
 * budget and ceiling — not a tenant connector — so it can never appear in
 * PROVIDERS_OF, and the pull layer needs a DataForSEO materialisation step
 * before the script can run at all.
 */
const SEO_READ_PACK: readonly PackStepSpec[] = [
  {
    file: 'preflight.py',
    // `--config` is ONE JSON object about the tenant. It was handed the
    // [removed when published: a note that named a real site or a private business detail]
    // here with "[Errno 21] Is a directory" (operator_runs, 2026-09-28).
    args: (c) => ({ tenant: c.run.workspace_id, today: c.run.run_date, config: c.config }),
  },
  {
    file: 'check_fact_rot.py',
    // The MERGED skill ships one check_fact_rot.py and it takes --reference
    // (a directory OR one .md file). The old SEO copy took --facts; passing
    // that here was exit 3 on every nightly — caught the day these tests were
    // brought back from the archive (2026-08-25). The file handed over is
    // still facts.md; only the flag name follows the script's own contract.
    //
    // 2026-09-28: and facts.md itself is gone. The merged skill split it into
    // facts-search.md, facts-paid.md and facts-conversion.md; this is the SEO
    // pack, so it reads the search facts.
    args: (c) => ({ reference: join(c.reference, 'facts-search.md'), today: c.run.run_date }),
  },
  {
    // CVL-92 / S4. The per-page checks read the bytes site-crawl already
    // fetched, and need no connector: a tenant who has connected nothing still
    // gets findings, which is every tenant today (`connections` = 0 in
    // production).
    //
    // S20 — FOUR STEPS USED TO SIT AROUND THIS ONE AND NO LONGER DO.
    // `robots_match.py`, `hreflang_graph.py`, `csp_audit.py` and
    // `schema_audit.py` read the same crawl document and re-derived, with
    // their own thresholds, questions the crawler now answers itself on every
    // crawl and files as finding ids — robots-txt-*, blocked-by-*,
    // hreflang-*, missing-csp / csp-allows-unsafe-inline, structured-data-*.
    // Two producers of one verdict do not agree for long, and when they
    // disagree the owner sees both. The scripts are deleted and their README
    // rows struck; what asserts the behaviour now is the crawler's own suite,
    // which is where the checks live.
    //
    // AND `cwv_verdict.py` WENT WITH THEM, once S14 and S36 gave it a home.
    // It was kept back because the crawler had no vitals of any kind and
    // deleting it would have removed the only Core Web Vitals reading this
    // product had. S14 stores lab vitals per page in the crawler and S36
    // renders them beside the tag's field vitals, each labelled and never
    // averaged — so the fifth script became what the other four already were,
    // a second opinion on a question the crawler now answers itself.
    file: 'page_audit.py',
    args: (c) => ({ doc: c.doc('site_crawl') }),
  },
];

export const PACK_OF: Record<string, readonly PackStepSpec[]> = {
  seo_nightly_digest: SEO_READ_PACK,
  seo_weekly_report: SEO_READ_PACK,
  seo_scheduled_report: SEO_READ_PACK,
  paid_nightly_narration: PAID_READ_PACK,
  paid_weekly_report: PAID_READ_PACK,
};

export interface DeclaredGap {
  script: string;
  reason: string;
}

/**
 * Measurements a run class owes its owner and cannot make yet. These ride
 * into the payload's ONE limits list, so the report states the missing axis
 * in §3 instead of publishing a digest that silently has no device split —
 * the audit floor's own rule (cvl-paid-operator/SKILL.md:135): a digest
 * below the floor is generic, and generic is a defect.
 *
 * Every script named here exists on disk and is unit-tested. What is missing
 * is the PULL, and the reason says which.
 *
 * Both SEO classes owe the same measurements and cannot make any of them
 * yet, so the list is shared rather than copied — two copies drift, and a
 * gap that silently stops being declared for one class is worse than no
 * declaration.
 */
const SEO_DECLARED_GAPS: readonly DeclaredGap[] = [
  {
    script: 'intent_match.py',
    reason:
      'not run: it needs a GSC query pull, an Ads keyword/gclid pull and a ' +
      'CVL sessions document, and none of the three has a producer — no ' +
      'verdict this run on whether a page says what its traffic asked for',
  },
  {
    script: 'verdict.py',
    reason:
      'not run: nothing reads fix_ledger or change_markers into a change ' +
      'record, and no pull produces the GSC URL-Inspection observations it ' +
      'gates on — no "we changed X on the 3rd, here is what it did" this run',
  },
  {
    script: 'power_gate.py',
    reason:
      'not run: no GSC click history pull exists, so there is no pre-period ' +
      'to estimate how noisy this page group is — we cannot say how many ' +
      'clicks any verdict would need',
  },
  {
    script: 'brief_gate.py',
    reason:
      'not run: no interview record exists, so no page has typed slots to gate ' +
      '— nothing here decides whether a page has a first-hand angle or should ' +
      'not be written at all',
  },
  {
    script: 'slop_guard.py',
    reason:
      'not run: nothing produces a published-pages document, so a candidate ' +
      'page cannot be compared against what is already live — no scaled-sameness ' +
      'or doorway check this run, and those are the failures a per-page gate ' +
      'cannot see',
  },
];

export const DECLARED_GAPS_OF: Record<string, readonly DeclaredGap[]> = {
  seo_nightly_digest: SEO_DECLARED_GAPS,
  seo_weekly_report: SEO_DECLARED_GAPS,
  seo_scheduled_report: SEO_DECLARED_GAPS,
  paid_weekly_report: [
    {
      script: 'segment_decompose.py',
      reason:
        'not run: no segmented Ads pull exists (segments.device, segments.hour, ' +
        'segments.day_of_week, segments.ad_network_type) — no device, daypart or ' +
        'network verdict this run',
    },
    {
      script: 'search_term_waste.py',
      reason:
        'not run: no search_term_view or negative-list pull exists — no ' +
        'zero-conversion spend figure and no negative-coverage check this run',
    },
    {
      script: 'conversion_integrity.py',
      reason:
        'not run: its --capability record needs a conversion_action pull, which ' +
        'does not exist — what Google is optimising toward is unstated this run',
    },
    {
      script: 'post_click_join.py',
      reason:
        'not run: the click_view pull exists (adsClickViewDoc) but is not wired ' +
        'into a pack, and the CVL sessions document has no producer — no ' +
        'spend-weighted post-click failure this run',
    },
  ],
};

/**
 * THE TENANT CONFIG preflight.py VALIDATES (SKILL.md P1, tools/README.md).
 * Nothing wrote one until 2026-09-28, so the step could never pass.
 *
 * Every field says what the WORKER measured, never what it assumed:
 *   rules_loaded         the worker refused to boot unless every pack script
 *                        and pack doc was present (`assertPacksPresent`).
 *   listing_budget_chars the skill listing the worker measured at boot.
 *   migrated_past_0021   the worker read `workspaces.site_url` for this run,
 *                        a column migration 0022 added — the read succeeding
 *                        is the proof.
 *   single_hostname      null: NOT decided here. `preflight_events.py` decides
 *                        it from the tenant's events and refuses a
 *                        multi-hostname site by name; a guess here would be a
 *                        second, unmeasured answer to the same question.
 *   connectors           the providers this run class reads, and whether the
 *                        pull produced each one.
 */
export function preflightConfig(input: {
  tenant: string;
  siteUrl: string | null;
  connectors: Record<string, boolean>;
  listingChars: number;
}): Record<string, unknown> {
  return {
    tenant: input.tenant,
    site_url: input.siteUrl,
    rules_loaded: true,
    listing_budget_chars: input.listingChars,
    migrated_past_0021: true,
    single_hostname: null,
    connectors: input.connectors,
    required_connectors: [],
  };
}

export function toolsDir(skillsDir: string, runType: string): string {
  const operator = OPERATOR_OF[runType];
  if (!operator) throw new Error(`operator-worker: no operator owns run class ${runType}`);
  return join(skillsDir, operator, 'tools');
}

/** Every script every configured pack names, with its absolute path. */
export function packFiles(
  skillsDir: string,
  runType: string,
): Array<{ name: string; path: string }> {
  const dir = toolsDir(skillsDir, runType);
  return (PACK_OF[runType] ?? []).map((step) => ({
    name: step.file,
    path: join(dir, step.file),
  }));
}

/**
 * Gate 3. Named missing scripts, not a boolean — whoever reads the boot
 * failure needs to know WHICH, and a list of four is a work item.
 */
export function missingPackScripts(skillsDir: string): string[] {
  const missing: string[] = [];
  for (const runType of Object.keys(PACK_OF)) {
    for (const step of packFiles(skillsDir, runType)) {
      if (!existsSync(step.path)) missing.push(`${runType}: ${step.path}`);
    }
  }
  return missing;
}

export function assertPacksPresent(skillsDir: string): void {
  const missing = missingPackScripts(skillsDir);
  if (missing.length > 0) {
    throw new Error(
      `operator-worker: ${missing.length} script(s) named by a pack are not on disk — ` +
        `refusing to start rather than narrate around them:\n  ${missing.join('\n  ')}`,
    );
  }
}

/**
 * Gate 4. Every document a pack step asks for must be producible by that
 * class's own providers, because `doc()` throws at RUN time otherwise —
 * after the pull has already spent real vendor calls on the tenant.
 *
 * The check exercises each step's OWN arg builder against a recording
 * context, so it can never drift from the thing it is checking the way a
 * hand-maintained list beside it would.
 */
export function unproducibleDocs(
  packOf: Record<string, readonly PackStepSpec[]> = PACK_OF,
  providersOf: Record<string, readonly ConnectProvider[]> = PROVIDERS_OF,
): string[] {
  const wrong: string[] = [];
  for (const runType of Object.keys(packOf)) {
    const produces = providersOf[runType] ?? [];
    for (const step of packOf[runType] ?? []) {
      const asked: string[] = [];
      step.args({
        run: {
          id: 'boot',
          workspace_id: 'boot',
          run_type: runType,
          run_date: '1970-01-01',
          attempt: 0,
        },
        doc: (name) => {
          asked.push(name);
          return name;
        },
        config: 'boot',
        reference: 'boot',
        depth: '0',
        ceilingUsd: '0',
        floor: '0',
      });
      for (const name of asked) {
        if ((produces as readonly string[]).includes(name)) continue;
        // A worker-materialised document has no provider by design; the gate
        // is about a step naming something NOTHING produces. It must be read
        // PER RUN TYPE: the worker only materialises what SELF_PRODUCED_OF
        // lists for this class, so a step asking for a self-produced doc its
        // own class does not list would pass boot and throw at `doc()`
        // mid-run — exactly the "after the vendor calls were spent" failure
        // this gate exists to prevent.
        if ((SELF_PRODUCED_OF[runType] ?? []).includes(name)) continue;
        if (SELF_PRODUCED_DOCS.includes(name)) {
          wrong.push(
            `${runType}: ${step.file} wants self-produced document "${name}", which ` +
              `SELF_PRODUCED_OF does not list for this run class, so the worker ` +
              `never materialises it`,
          );
          continue;
        }
        wrong.push(
          `${runType}: ${step.file} wants document "${name}", which no provider of ` +
            `that class produces (produces: ${produces.join(', ') || 'none'})`,
        );
      }
    }
  }
  return wrong;
}

export function assertPackDocsProducible(): void {
  const wrong = unproducibleDocs();
  if (wrong.length > 0) {
    throw new Error(
      `operator-worker: ${wrong.length} pack step(s) name a document the pull cannot ` +
        `produce — they would throw mid-run, after the vendor calls were already ` +
        `spent:\n  ${wrong.join('\n  ')}`,
    );
  }
}

/**
 * The operator core the narration is given (CVL-90 / S7): the TEXT of
 * `core/operator-core.md`, which each skill's own header declares is
 * "assembled into every model call by the runtime" and which a drift test
 * pins against SKILL.md.
 *
 * Two things this function got wrong, both measured:
 *
 *   1. it returned the PATH. narrateRun puts this value straight into the
 *      system message, so the model was handed a filename — no laws, no
 *      refusal table, no skeleton — and then asked to narrate spend.
 *   2. it read SKILL.md. SKILL.md is the authoring document: it carries
 *      preflight, run types, the bundle map and the eval list, and it does
 *      NOT carry the runtime rules the output gate enforces. Proven on live
 * [removed when published: a note that named a real site or a private business detail]
 *      6/6 trial model) passed numeric_fidelity — 53 numerals, zero
 *      unmatched — and FAILED output_contract_lint on three skeleton rules,
 *      including "nothing before §1", a sentence that exists only in
 *      core/operator-core.md.
 *
 * The refusal rows must travel VERBATIM in-prompt: condensed prompts
 * measurably lost E3, and both a path and the wrong file are limit cases of
 * condensing.
 */
/** Which lane block each sweep class narrates under. The merged skill's core
 *  says it is "assembled together with the ONE lane block the run needs" —
 *  this is that assembly. A class with no lane here refuses, same as a class
 *  with no operator. */
const LANE_OF: Record<string, string> = {
  seo_nightly_digest: 'core/lane-search.md',
  seo_weekly_report: 'core/lane-search.md',
  seo_scheduled_report: 'core/lane-search.md',
  paid_nightly_narration: 'core/lane-paid.md',
  paid_weekly_report: 'core/lane-paid.md',
};

export function spineFor(skillsDir: string, runType: string): string {
  const operator = OPERATOR_OF[runType];
  if (!operator) throw new Error(`operator-worker: no operator owns run class ${runType}`);
  const path = join(skillsDir, operator, 'core/operator-core.md');
  if (!existsSync(path)) {
    throw new Error(
      `operator-worker: ${operator} has no core/operator-core.md — refusing to narrate ` +
        `blind. SKILL.md is not a substitute: it does not carry the runtime rules the ` +
        `output gate enforces.`,
    );
  }
  const spine = readFileSync(path, 'utf8').trim();
  if (spine.length === 0) {
    throw new Error(`operator-worker: ${operator} core is empty — refusing to narrate blind`);
  }
  // THE LANE TRAVELS WITH THE CORE. The merged core carries the laws and the
  // skeleton; the refusal rows live in the lane files, and a spine without
  // them measurably lost E3. Found 2026-08-25, the day this suite came back
  // from the archive: the skills merged into core+lanes while the worker
  // slept, and nothing had implemented the assembly the core's own header
  // promises.
  const laneFile = LANE_OF[runType];
  if (!laneFile) throw new Error(`operator-worker: no lane block owns run class ${runType}`);
  const lanePath = join(skillsDir, operator, laneFile);
  if (!existsSync(lanePath)) {
    throw new Error(`operator-worker: ${operator} is missing ${laneFile} — refusing to narrate blind`);
  }
  const lane = readFileSync(lanePath, 'utf8').trim();
  if (lane.length === 0) {
    throw new Error(`operator-worker: ${operator} ${laneFile} is empty — refusing to narrate blind`);
  }
  return `${spine}\n\n${lane}`;
}
