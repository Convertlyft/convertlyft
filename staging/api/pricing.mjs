import { renderPricingV2Page } from './_lib/pricing-page-v2.mjs';
import { isFlagOn } from './_lib/flags.mjs';
import { gatePool } from './_lib/gate.mjs';

/**
 * GET /pricing — pricing spec §4, build order §8 step 7.
 *
 * THE SWITCH FIRST. While PAID_PLANS_OPEN is false the page is a 307 to `/` (spec §4 "stays off
 * until PAID_PLANS_OPEN"), uncached so flipping the constant shows on the next request.
 * `staging/vercel.json` rewrites `/pricing` here; the static redirect it replaced could never have
 * turned on.
 *
 * ONE PAGE. CVL-448 (a): credits are a hidden cost meter, so the page is the Free + Pro ladder from
 * pricing-v2.ts whatever CVL_PRICING_V2 says, and the old credits help page (/pricing/credits,
 * ?page=credits) is a permanent redirect to /pricing.
 *
 * Literal import specifiers only (staging/tests/admin-paid-switch-traceable.test.mjs): Vercel
 * bundles what it can trace, and a computed import left the vendored switch out of production.
 * The TypeScript fallbacks are for the local test run, where nothing is vendored.
 */
const SWITCH_SOURCES = [
  () => import('../vendor/connect/lib/early-access.mjs'),
  () => import('../../apps/connect-server/lib/early-access.ts'),
];
// The dogfood tag (scripts/dogfood-tag.mjs) for a function-served page: build-staging.mjs vendors the real
// injector on a --prod build and a no-op otherwise, the same prod-only rule as the static pages (CVL-388:
// [removed when published: a note that named a real site or a private business detail]
const TAG_SOURCES = [
  () => import('../vendor/dogfood-tag.mjs'),
  async () => ({ injectDogfoodTag: (html) => html }),
];
// The ladder's numbers, one module for every channel.
const V2_SOURCES = [
  () => import('../vendor/db/pricing-v2.mjs'),
  () => import('../../packages/db/src/pricing-v2.ts'),
];

let override = null;
let loaded = null;

/** Test seam: { open, v2?, tag?, env? } (env: the variables the page reads, CVL-640); null restores the real runtime. */
export function setPricingPageRuntimeForTesting(injected) {
  override = injected;
}

async function firstOf(sources) {
  let last;
  for (const load of sources) {
    try {
      return await load();
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

async function tagged(rt, html) {
  const { injectDogfoodTag } = rt.tag ?? (await firstOf(TAG_SOURCES));
  return injectDogfoodTag(html);
}

async function runtime() {
  if (override) return override;
  if (!loaded) loaded = { open: (await firstOf(SWITCH_SOURCES)).PAID_PLANS_OPEN === true };
  return loaded;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.end();
    return;
  }
  const rt = await runtime();
  if (!rt.open) {
    res.statusCode = 307;
    res.setHeader('location', '/');
    res.setHeader('cache-control', 'no-store');
    res.end();
    return;
  }
  const page = new URL(req.url ?? '/', 'https://convertlyft.example').searchParams.get('page');
  // CVL-448 (a): no credits page, switch or not.
  if (page === 'credits') {
    res.statusCode = 301;
    res.setHeader('location', '/pricing');
    res.setHeader('cache-control', 'no-store');
    res.end();
    return;
  }
  const v2 = rt.v2 ?? (await firstOf(V2_SOURCES));
  // CVL-592: above the top step is said only while the runtime flag extra_visits is on (no pool: off).
  const pool = rt.extraVisits === undefined ? gatePool() : null;
  const extraOn = rt.extraVisits ?? (pool ? await isFlagOn(pool, v2.EXTRA_VISITS_FLAG) : false);
  const extra = extraOn ? { steps: v2.PRO_STEPS, rate: v2.EXTRA_VISITS_USD_PER_1000, bill: v2.topStepBillUsd, words: v2.EXTRA_VISITS_WORDS } : null;
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=300, s-maxage=600');
  res.setHeader('x-cvl-price-source', 'v2');
  // CVL-640: the reverse trial's line only while it is given (plan-overrides.ts reverseTrialOn reads the same variable).
  const trialOn = (rt.env ?? process.env).CVL_REVERSE_TRIAL === '1';
  // CVL-787 VS4: all of TRIAL's page lines (the opening line, the tag beside "Pro", the line under its button).
  const trial = trialOn ? v2.TRIAL_WORDS ?? null : null;

  res.end(req.method === 'HEAD' ? '' : await tagged(rt, renderPricingV2Page({ free: v2.FREE_STEP, steps: v2.PRO_STEPS, talkTo: v2.TALK_TO_US, words: v2.PRICING_WORDS, seo: v2.SEO_REPORTS_PRICING, seoWords: v2.SEO_REPORTS_WORDS, extra, trial, names: v2.PLAN_NAMES })));
}
