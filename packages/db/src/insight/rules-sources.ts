/**
 * CVL-388 S14 (grill Q9): the rules that read Traffic › Sources in the weekly window (signals.ts sourceSignals) — a
 * landing page against its own source. The source's words are the owner's (SOURCES), never its code.
 */
import type { Candidate, Rule } from './types';
import { signal, signalsOf } from './signals';
import { countConfidence, wilsonLower } from './math';
import { aOrAn, candidate, full, per100, resultsOf } from './rules-shared';
import { CONVERSION_MIN_ENTERING_SESSIONS, CONVERSION_RELATIVE_THRESHOLD } from '../digest';
import { SOURCES } from '../owner-words';
import { PAGE_TYPE_ONE, type PageType } from '../page-types/types';
import { pagePathKey } from '../page-types/path-key';

const sourceWord = (code: string): string => (SOURCES as Record<string, { label: string }>)[code]?.label ?? code;

/**
 * Landing vs landing, same source: visits from one source that land on this page end in a result far less often than
 * the same source's visits to its other landing pages. The baseline is that source's own other pages, never the site:
 * [removed when published: a note that named a real site or a private business detail]
 */
const sourceLanding: Rule = {
  id: 'cro.source-landing',
  surface: 'paths',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never compare with an industry average or another source, and never turn the gap into money',
  claimType: 'level',
  effort: 'medium',
  defaults: {
    minVisits: CONVERSION_MIN_ENTERING_SESSIONS,
    // A page expected to have fewer results than this at its source's rate is too small to call short (MCP sources).
    minExpected: 5,
    leakRatio: 1 - CONVERSION_RELATIVE_THRESHOLD,
  },
  fire(set, thr) {
    const R = resultsOf(set);
    const pages = signalsOf(set, 'source.page');
    const out: Candidate[] = [];
    for (const s of pages) {
      const source = String(s.meta?.source ?? '');
      const path = String(s.meta?.path ?? '');
      const visits = s.denominator ?? 0;
      const restVisits = Number(s.meta?.sourceVisits ?? 0) - visits;
      const restResults = Number(s.meta?.sourceConversions ?? 0) - s.n;
      if (!source || !path || visits < thr('minVisits') || restVisits < thr('minVisits') || restResults <= 0) continue;
      const restRate = restResults / restVisits;
      if (visits * restRate < thr('minExpected')) continue;
      const rate = s.n / visits;
      if (rate > restRate * thr('leakRatio')) continue;
      // The page that does best for the same source, with enough visits to say so: the fix names it.
      const best = pages
        .filter((p) => p.meta?.source === source && p.meta?.path !== path && (p.denominator ?? 0) >= thr('minVisits'))
        .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))[0];
      const src = sourceWord(source);
      const shortfall = Math.max(0, Math.round(visits * restRate) - s.n);
      const belowFloor = 1 - wilsonLower(visits - s.n, visits) >= restRate;
      const others = `the other pages ${src} visits land on`;
      out.push(
        candidate(
          {
            ruleId: 'cro.source-landing',
            stableKey: `cro:source-landing:${source}:${path}`,
            subjectKind: 'page',
            subject: `${source}|${path}`,
            surface: 'paths',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `Visits from ${src} that land on ${path} end in ${aOrAn(R.one)} less often than on your other pages`,
            body:
              `${full(s.n)} of ${full(visits)} visits from ${src} that started on ${path} ended in ${aOrAn(R.one)} — ${per100(rate)} in 100, ` +
              `against ${per100(restRate)} in 100 on ${others} (${full(restResults)} of ${full(restVisits)}). ` +
              `At that rate this page would have had ${full(shortfall)} more ${shortfall === 1 ? R.one : R.many}.`,
            fix: best?.meta?.path
              ? `Give ${path} the opening ${String(best.meta.path)} has for ${src} visitors — its headline, its first button and what it ` +
                `asks them to do — since ${String(best.meta.path)} turns ${per100(best.rate ?? 0)} in 100 of them into ${R.many}. Change one of the three first.`
              : `Make the first screen of ${path} answer what ${src} visitors came for, with one clear way to make ${aOrAn(R.one)}.`,
            metricName: `Visits from ${src} that ended in ${aOrAn(R.one)}`,
            metricValue: s.n,
            denominator: visits,
            rate,
            confidence: countConfidence(visits, 100),
            impactSessions: shortfall,
            impactNote: `the gap to ${others}, counted in ${R.many}`,
            belowFloor,
            unit: 'visits',
            test: {
              claim: 'level', successes: s.n, trials: visits, baseline: restRate, basis: 'source', baseN: restVisits,
              baseLabel: others, result: R.many, side: 'below', k: pages.filter((p) => p.meta?.source === source).length,
            },
            evidence: [
              { name: 'Page', value: path },
              { name: 'Source', value: src },
              { name: `Visits from ${src}`, value: visits },
              { name: 'This page', value: `${per100(rate)} in 100` },
              { name: `The other pages ${src} visits land on`, value: `${per100(restRate)} in 100` },
              ...(best?.meta?.path ? [{ name: 'Does best', value: String(best.meta.path) }] : []),
            ],
            prediction: { metric: `source.page:${source}|${path}`, direction: 'up', deltaPct: 20, afterDays: 21 },
          },
        ),
      );
    }
    return out;
  },
};


/** Page types an ad should not land on: they inform or close, they do not sell or take an enquiry. */
const NOT_A_LANDING: ReadonlySet<PageType> = new Set<PageType>(['blog_post', 'blog_index', 'about', 'legal', 'thank_you']);

/**
 * An ad lands on the wrong kind of page: paid visits arrive on a page whose TRUSTED type informs or closes (a blog
 * post, About, Legal, a thank-you page) instead of selling or taking an enquiry. A guessed type never fires it.
 */
const adWrongPage: Rule = {
  id: 'acq.ad-wrong-page',
  surface: 'analytics',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never say the ad is bad, only where it sends people; never fire on a page type that is only a guess',
  claimType: 'fact',
  effort: 'small',
  defaults: { minVisits: 30 },
  fire(set, thr) {
    const R = resultsOf(set);
    const paid = signalsOf(set, 'source.page').filter((s) => s.meta?.source === 'paid');
    const typeOf = (path: string) => set.pageTypes?.get(pagePathKey(path))?.trusted ?? null;
    // The paid landing page that does best and is the right kind of page: where the ad should send people.
    const good = paid
      .filter((p) => (p.denominator ?? 0) >= thr('minVisits') && !NOT_A_LANDING.has(typeOf(String(p.meta?.path)) as PageType))
      .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))[0];
    const out: Candidate[] = [];
    for (const s of paid) {
      const path = String(s.meta?.path ?? '');
      const type = typeOf(path);
      const visits = s.denominator ?? 0;
      if (!type || !NOT_A_LANDING.has(type) || visits < thr('minVisits')) continue;
      const src = sourceWord('paid');
      const target = good?.meta?.path ? String(good.meta.path) : null;
      out.push(
        candidate(
          {
            ruleId: 'acq.ad-wrong-page',
            stableKey: `acq:ad-wrong-page:${path}`,
            subjectKind: 'page',
            subject: path,
            surface: 'analytics',
            severity: 'warn',
            effort: 'small',
          },
          {
            title: `${full(visits)} visits from ${src} land on ${path}, ${PAGE_TYPE_ONE[type].replace(/^your /, '').toLowerCase()} that does not ask for ${aOrAn(R.one)}`,
            body:
              `${full(visits)} visits from ${src} started on ${path}, which is ${PAGE_TYPE_ONE[type]}. ${full(s.n)} of them ended in ${aOrAn(R.one)}` +
              (target ? `, against ${per100(good!.rate ?? 0)} in 100 for the ${src} visits that land on ${target}.` : '.'),
            fix: target
              ? `Change the ad link that sends people to ${path} so it goes to ${target}, the page your ${src} visits turn into ${R.many} most often.`
              : `Change the ad link that sends people to ${path} so it goes to the page that sells what the ad offers, with ${R.way}.`,
            metricName: `Visits from ${src}`,
            metricValue: visits,
            denominator: null,
            rate: null,
            confidence: countConfidence(visits, 100),
            impactSessions: visits,
            impactNote: `visits from ${src} on a page that does not sell`,
            unit: 'visits',
            test: { claim: 'presence', sessions: visits },
            evidence: [
              { name: 'Page', value: path },
              { name: 'Page type', value: PAGE_TYPE_ONE[type] },
              { name: `Visits from ${src}`, value: visits },
              { name: `Ended in ${aOrAn(R.one)}`, value: s.n },
              ...(target ? [{ name: 'Send them to', value: target }] : []),
            ],
            prediction: { metric: `source.page:paid|${path}`, direction: 'down', deltaPct: -70, afterDays: 14 },
          },
        ),
      );
    }
    return out;
  },
};

/**
 * AI tools send people here (source ai_tools: a link in an AI answer, or an AI tool's own browser). Two findings from
 * one read: a win when those visits end in a result clearly more often than the site's, and a lost one when they come
 * in numbers and none end in a result the site's rate expects. Either way it names where they land.
 */
const aiTools: Rule = {
  id: 'acq.ai-tools',
  surface: 'analytics',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never say which AI tool or what it said: the visit only shows where it came from',
  claimType: 'level',
  effort: 'small',
  defaults: { minVisits: 30, minResults: 5, winRatio: 1 + CONVERSION_RELATIVE_THRESHOLD },
  fire(set, thr) {
    const R = resultsOf(set);
    const totals = signalsOf(set, 'source.total');
    const ai = totals.find((t) => t.subject === 'ai_tools');
    const visits = ai?.denominator ?? 0;
    if (!ai || visits < thr('minVisits')) return [];
    const siteVisits = totals.reduce((n, t) => n + (t.denominator ?? 0), 0);
    const siteResults = totals.reduce((n, t) => n + t.n, 0);
    if (siteVisits <= visits || siteResults <= 0) return [];
    const siteRate = siteResults / siteVisits;
    const rate = ai.n / visits;
    // [removed when published: a note that named a real site or a private business detail]
    const win = ai.n >= thr('minResults') && rate >= siteRate * thr('winRatio') && wilsonLower(ai.n, visits) > siteRate;
    const silent = ai.n === 0 && visits * siteRate >= thr('minResults');
    if (!win && !silent) return [];
    const top = signalsOf(set, 'source.page').filter((p) => p.meta?.source === 'ai_tools')
      .sort((a, b) => (b.denominator ?? 0) - (a.denominator ?? 0))[0];
    const where = top?.meta?.path ? String(top.meta.path) : null;
    const src = sourceWord('ai_tools');
    return [
      candidate(
        {
          ruleId: 'acq.ai-tools',
          stableKey: 'acq:ai-tools',
          subjectKind: 'channel',
          subject: 'ai_tools',
          surface: 'analytics',
          severity: win ? 'win' : 'warn',
          effort: 'small',
        },
        {
          title: win
            ? `Visits from ${src} end in ${aOrAn(R.one)} more often than your average visit: ${per100(rate)} in 100`
            : `${full(visits)} visits came from ${src} and none ended in ${aOrAn(R.one)}`,
          body:
            `${full(ai.n)} of ${full(visits)} visits from ${src} ended in ${aOrAn(R.one)}, against ${per100(siteRate)} in 100 across your site` +
            (where ? `. Most of them land on ${where} (${full(top!.denominator ?? 0)}).` : '.'),
          fix: win
            ? `Keep ${where ?? 'the page AI tools send people to'} ready for them: its price or offer and ${R.way} in the first screen, and link it from your home page so more visits find it.`
            : `Give ${where ?? 'the page AI tools send people to'} ${R.way} in its first screen and the facts an AI answer quotes (price, place, hours), so more of the visits it sends end in ${aOrAn(R.one)}.`,
          metricName: `Visits from ${src} that ended in ${aOrAn(R.one)}`,
          metricValue: ai.n,
          denominator: visits,
          rate,
          confidence: countConfidence(visits, 100),
          impactSessions: visits,
          impactNote: `visits from ${src}`,
          unit: 'visits',
          test: { claim: 'level', successes: ai.n, trials: visits, baseline: siteRate, basis: 'site', baseN: siteVisits, result: R.many, side: win ? 'above' : 'below' },
          evidence: [
            { name: 'Source', value: src },
            { name: `Visits from ${src}`, value: visits },
            { name: `Ended in ${aOrAn(R.one)}`, value: ai.n },
            { name: 'Your site', value: `${per100(siteRate)} in 100` },
            ...(where ? [{ name: 'Where most land', value: where }] : []),
          ],
          prediction: { metric: 'source.total:ai_tools', direction: 'up', deltaPct: 20, afterDays: 28 },
        },
      ),
    ];
  },
};

/**
 * A product page falls short: a product added to the cart far less often, per page view, than the shop's other
 * products together. Needs the site to send add_to_cart (no signal otherwise). The stake is the visits that would have
 * added it at the other products' rate, an estimate.
 */
const productShort: Rule = {
  id: 'cro.product-short',
  surface: 'paths',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never blame the product itself or its price; compare only with this shop’s own other products',
  claimType: 'level',
  effort: 'medium',
  // [removed when published: a note that named a real site or a private business detail]
  defaults: { minViews: 200, minExpected: 5, leakRatio: 1 - CONVERSION_RELATIVE_THRESHOLD, top: 3 },
  fire(set, thr) {
    const all = signalsOf(set, 'product.add_to_cart');
    const views = all.reduce((n, p) => n + (p.denominator ?? 0), 0);
    const adds = all.reduce((n, p) => n + p.n, 0);
    const name = (p: (typeof all)[number]) => String(p.meta?.name ?? p.subject);
    const out: Candidate[] = [];
    for (const p of all) {
      const v = p.denominator ?? 0;
      const restViews = views - v;
      const restAdds = adds - p.n;
      if (v < thr('minViews') || restViews < thr('minViews') || restAdds <= 0) continue;
      const restRate = restAdds / restViews;
      if (v * restRate < thr('minExpected')) continue;
      const rate = p.n / v;
      if (rate > restRate * thr('leakRatio')) continue;
      const best = all.filter((o) => o !== p && (o.denominator ?? 0) >= thr('minViews')).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))[0];
      const shortfall = Math.max(0, Math.round(v * restRate) - p.n);
      out.push(
        candidate(
          {
            ruleId: 'cro.product-short',
            stableKey: `cro:product-short:${p.subject}`,
            subjectKind: 'page',
            subject: p.subject,
            surface: 'paths',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `${name(p)} is added to the cart less often than your other products: ${per100(rate)} in 100 page views`,
            body: `${full(p.n)} visits added ${name(p)} to the cart from ${full(v)} page views, against ${per100(restRate)} in 100 for your other products together. At their rate, ${full(shortfall)} more visits would have added it.`,
            // Under 1 in 100 views it is likely not on sale at all (out of stock, no price): that is the fix to check first.
            fix: rate < 0.01
              ? `Make sure ${name(p)} can be bought: if it is out of stock or cannot be bought, say so on its page with when it is back or the nearest alternative; if it can, put its price and Add to cart button in the first screen on a phone.`
              : best
              ? `Give ${name(p)}'s page what ${name(best)}'s page shows in its first screen on a phone: the price, delivery and the Add to cart button. Change one of the three first.`
              : `Put the price, delivery and the Add to cart button of ${name(p)} in its first screen on a phone.`,
            metricName: 'Visits that added it to the cart',
            metricValue: p.n,
            denominator: v,
            rate,
            confidence: countConfidence(v, 100),
            impactSessions: shortfall,
            impactNote: 'visits that would have added it at your other products’ rate',
            unit: 'page views',
            test: { claim: 'level', successes: p.n, trials: v, baseline: restRate, basis: 'source', baseN: restViews,
              baseLabel: 'your other products', result: 'visits that added it to the cart', side: 'below', k: all.length },
            evidence: [
              { name: 'Product', value: name(p) },
              { name: 'Page views', value: v },
              { name: 'Visits that added it to the cart', value: p.n },
              { name: 'Your other products', value: `${per100(restRate)} in 100` },
              ...(best ? [{ name: 'Does best', value: name(best) }] : []),
            ],
            prediction: { metric: `product.add_to_cart:${p.subject}`, direction: 'up', deltaPct: 20, afterDays: 21 },
          },
        ),
      );
    }
    // The biggest stakes first, at most `top` of them: a shop of thousands of products is not a list of thousands.
    return out.sort((a, b) => (b.impactSessions ?? 0) - (a.impactSessions ?? 0)).slice(0, thr('top'));
  },
};

/**
 * A campaign link brings visits and no results: one utm campaign of a source, with enough visits that the site's own
 * rate expects results, and none. Suppressed while the result count is known-incomplete (acq.paid-no-conversion's
 * rule): the mapping to-do owns that story. Ad sets are not read yet (no reader carries utm_content).
 */
const campaignNothing: Rule = {
  id: 'acq.campaign-nothing',
  surface: 'analytics',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard: 'never say the campaign wasted money: we do not see what it cost',
  claimType: 'level',
  effort: 'medium',
  defaults: { minVisits: 30, minExpected: 5 },
  fire(set, thr) {
    const R = resultsOf(set);
    const mapping = signal(set, 'install.conversion_mapping');
    const covered = (mapping?.meta?.covered ?? []) as string[];
    const unmapped = (mapping?.meta?.firedButUnmapped ?? []) as string[];
    if (mapping && (covered.length === 0 || unmapped.length > 0)) return [];
    const channels = signalsOf(set, 'channel.conversion');
    const siteVisits = channels.reduce((n, c) => n + (c.denominator ?? 0), 0);
    const siteResults = channels.reduce((n, c) => n + c.n, 0);
    if (siteVisits <= 0 || siteResults <= 0) return [];
    const siteRate = siteResults / siteVisits;
    return signalsOf(set, 'utm.campaign')
      .filter((u) => u.n === 0 && (u.denominator ?? 0) >= thr('minVisits') && (u.denominator ?? 0) * siteRate >= thr('minExpected'))
      .map((u) => {
        const visits = u.denominator ?? 0;
        const source = String(u.meta?.source ?? '');
        const campaign = String(u.meta?.campaign ?? '');
        const expected = Math.round(visits * siteRate);
        return candidate(
          {
            ruleId: 'acq.campaign-nothing',
            stableKey: `acq:campaign-nothing:${source}:${campaign}`,
            subjectKind: 'channel',
            subject: u.subject,
            surface: 'analytics',
            severity: 'broken',
            effort: 'medium',
          },
          {
            title: `The campaign “${campaign}” brought ${full(visits)} visits and no ${R.many}`,
            body: `${full(visits)} visits came from links tagged with the campaign “${campaign}” (source ${source}) and none ended in ${aOrAn(R.one)}. At your site’s own rate, ${per100(siteRate)} in 100, about ${full(expected)} would have.`,
            fix: `Change where the “${campaign}” links send people: point them at the page that sells what the campaign offers, with ${R.way} in its first screen, or pause the campaign until it does.`,
            metricName: `Visits without ${aOrAn(R.one)}`,
            metricValue: visits,
            denominator: visits,
            rate: 0,
            confidence: countConfidence(visits, 100),
            impactSessions: visits,
            impactNote: `visits from the campaign that ended in no ${R.one}`,
            unit: 'visits',
            test: { claim: 'level', successes: 0, trials: visits, baseline: siteRate, basis: 'site', baseN: siteVisits, result: R.many, side: 'below', minTier: 'early' },
            evidence: [
              { name: 'Campaign', value: campaign },
              { name: 'Source', value: source },
              { name: 'Visits', value: visits },
              { name: `Expected, estimated from your site’s own rate`, value: expected },
            ],
            prediction: { metric: `utm.campaign:${u.subject}`, direction: 'up', deltaPct: 100, afterDays: 21 },
          },
        );
      });
  },
};

export const SOURCE_RULES: Rule[] = [sourceLanding, adWrongPage, aiTools, productShort, campaignNothing];
