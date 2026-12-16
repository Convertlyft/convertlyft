/**
 * Where the traffic came from, what it cost, and whether we can count it at
 * all — the Settings, Analytics, Channels and Home surfaces.
 *
 * `install.conversion-mapping` leads this file on purpose: until a workspace
 * can count a conversion, every other sentence about acquisition on it is
 * about a number that is structurally zero.
 */

import type { Candidate, Rule } from './types';
import { signal, signalsOf } from './signals';
import { countConfidence, deltaPct, pct, wilsonLower } from './math';
import { AD_HOST, aOrAn, candidate, full, resultsOf, trunc } from './rules-shared';
import { ROOMS, SOURCES, TODO_GROUPS } from '../owner-words';

/** A channel code (paid, organic_search, …) as the owner reads it (owner-words SOURCES). */
const sourceWord = (code: string): string => (SOURCES as Record<string, { label: string }>)[code]?.label ?? code;

const conversionMapping: Rule = {
  id: 'install.conversion-mapping',
  surface: 'settings',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a mapping gap is a settings fact, never a traffic or ranking problem',
  claimType: 'fact',
  effort: 'small',
  defaults: { minSessions: 30 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    const s = signal(set, 'install.conversion_mapping');
    if (!s || set.sessions < thr('minSessions')) return [];
    // ONLY WHEN NOTHING CAN COUNT A SALE. A contact click arriving unmapped on
    // a store whose purchase stage IS mapped is not "nothing is counting your
    // conversions" — purchases are counted. This fired, red and ranked first,
    // [removed when published: a note that named a real site or a private business detail]
    // owner with a real zero that his zero was a tracking fault. Unknown
    // (`null`) stays silent too: an unread mapping supports no claim.
    if (s.meta?.purchaseMapped !== false) return [];
    const fired = (s.meta?.firedButUnmapped ?? []) as string[];
    const covered = (s.meta?.covered ?? []) as string[];
    const counts = (s.meta?.counts ?? {}) as Record<string, number>;
    const out: Candidate[] = [];
    // The expensive case: the site emits the event and nothing counts it, so
    // every channel on every page reads as zero conversions. One row of
    // configuration, and until it is fixed no other conversion finding on this
    // workspace means anything.
    if (fired.length > 0) {
      out.push(
        candidate(
          {
            ruleId: 'install.conversion-mapping',
            stableKey: 'install:unmapped-conversion',
            subjectKind: 'install',
            subject: '',
            surface: 'settings',
            severity: 'broken',
            effort: 'small',
          },
          {
            title: `${R.headline} are happening and nothing is counting them`,
            body: `Your site sent ${fired.map((k) => `${k} ${full(counts[k] ?? 0)} times`).join(', ')} in this range, and none of them is set to count as ${aOrAn(R.one)}. Every channel will read as zero ${R.many} until one of them is.`,
            // The owner's words (30 Nov, CVL-1050): the "What counts as your result?" panel on Home (CVL-921 S10) is
            // where an event is set to count. Never "Settings → events": that screen never existed.
            fix: `Open What counts as your result? on Home and tick the event that is your ${R.one}; it counts from then on. Until then, nothing on this list about ${R.many} can be trusted.`,
            metricName: 'Results not being counted',
            metricValue: fired.length,
            denominator: null,
            rate: null,
            confidence: 1,
            impactSessions: set.sessions,
            impactNote: 'visits counted against the wrong outcome',
            evidence: [
              { name: 'Fired but unmapped', value: fired.join(', ') },
              { name: 'Already mapped', value: covered.join(', ') || 'none' },
              { name: 'Visits in range', value: set.sessions },
            ],
            prediction: { metric: 'conversions', direction: 'up', deltaPct: 0, afterDays: 7 },
          },
        ),
      );
    } else if (covered.length === 0) {
      out.push(
        candidate(
          {
            ruleId: 'install.conversion-mapping',
            stableKey: 'install:no-conversion',
            subjectKind: 'install',
            subject: '',
            surface: 'settings',
            severity: 'warn',
            effort: 'small',
            },
          {
            title: `Nothing counts as ${aOrAn(R.one)} on this site yet`,
            body: `${full(set.sessions)} visits were tracked and nothing on this site is set to count as ${aOrAn(R.one)}, so we cannot say whether any of them were worth anything.`,
            fix: `Open What counts as your result? on Home and tick the event that is your ${R.one}; it counts from then on.`,
            metricName: 'Results being counted',
            metricValue: 0,
            denominator: null,
            rate: null,
            confidence: 1,
            impactSessions: set.sessions,
            impactNote: 'visits that cannot be scored at all',
            evidence: [{ name: 'Visits in range', value: set.sessions }],
            prediction: { metric: 'conversions', direction: 'up', deltaPct: 0, afterDays: 7 },
          },
        ),
      );
    }
    return out;
  },
};

/**
 * CVL-388 What to do rework (owner 2026-10-19): a site whose type we do not know reads "Lost results" — so it is asked
 * what it sells, the one answer that names its results. Pinned Set-up (todo-groups.ts). The title is titles.ts'.
 */
const siteType: Rule = {
  id: 'install.site-type',
  surface: 'settings',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a site type is the owner\'s answer; never guess it in the sentence',
  claimType: 'fact',
  effort: 'small',
  defaults: { minSessions: 1 },
  fire(set, thr) {
    if (set.siteType && set.siteType !== 'unknown') return [];
    if (set.sessions < thr('minSessions')) return [];
    return [
      candidate(
        { ruleId: 'install.site-type', stableKey: 'install:site-type', subjectKind: 'install', subject: '', surface: 'settings', severity: 'warn', effort: 'small' },
        {
          title: TODO_GROUPS.knowTheType,
          body: 'We don’t know yet whether this site sells, takes enquiries or signs people up, so this list says “results” where it should say sales, enquiries or sign-ups.',
          fix: 'Open Settings › This site › Site type and choose what your site does.',
          metricName: 'Site type',
          metricValue: null,
          denominator: null,
          rate: null,
          confidence: 1,
          impactSessions: set.sessions,
          impactNote: 'visits whose results this list cannot name',
          evidence: [{ name: 'Visits in range', value: set.sessions }],
        },
      ),
    ];
  },
};

const paidNoConversion: Rule = {
  id: 'acq.paid-no-conversion',
  surface: 'analytics',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard: 'never say a channel wasted money while the count of sales and enquiries is known-incomplete',
  claimType: 'level',
  effort: 'medium',
  defaults: { minSessions: 25 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    // Suppressed entirely while the conversion count is known-incomplete —
    // either nothing is mapped, or an intent event is firing unmapped. The
    // mapping rule owns that story, and repeating it once per channel is how
    // the old engine produced four wrong sentences from one cause.
    const mapping = signal(set, 'install.conversion_mapping');
    const covered = (mapping?.meta?.covered ?? []) as string[];
    const unmapped = (mapping?.meta?.firedButUnmapped ?? []) as string[];
    if (mapping && (covered.length === 0 || unmapped.length > 0)) return [];
    const paid = signalsOf(set, 'channel.conversion').filter((s) => s.meta?.paid === true);
    return paid
      .filter((s) => s.n === 0 && (s.denominator ?? 0) >= thr('minSessions'))
      .map((s) => {
        const sessions = s.denominator ?? 0;
        // #4: what the site's own rate would have produced here. Zero out of a
        // small sample is not a finding on its own, so it is never more than an
        // early signal until the interval clears the site's rate.
        // Omitted at a site rate of zero: "0 expected" says nothing a reader can use.
        const expected = set.conversionRate ? Math.round(sessions * set.conversionRate * 10) / 10 : null;
        return candidate(
          {
            ruleId: 'acq.paid-no-conversion',
            stableKey: `acq:zero-conv:${s.subject}`,
            subjectKind: 'channel',
            subject: s.subject,
            surface: 'analytics',
            severity: 'broken',
            effort: 'medium',
          },
          {
            title: `${sourceWord(s.subject)} brings visits but no ${R.many}`,
            body: `${sourceWord(s.subject)} brought ${full(sessions)} visits in this range and none of them ${R.did}. ${s.meta?.withClickId ? `${full(Number(s.meta.withClickId))} of those arrived on a paid ad click, so this traffic was bought.` : ''}`.trim(),
            fix: `Watch one of these visits on the ${ROOMS.sessions.menu} page. If the page they land on is not what the ad promised, start there.`,
            metricName: `Visits without ${aOrAn(R.one)}`,
            metricValue: sessions,
            denominator: sessions,
            rate: 0,
            confidence: wilsonLower(sessions, sessions + 1),
            impactSessions: sessions,
            impactNote: 'paid visits with no measured outcome',
            unit: 'visits',
            test: {
              claim: 'level',
              successes: 0,
              trials: sessions,
              baseline: set.conversionRate ?? 0,
              basis: 'site',
              baseN: set.sessions,
              result: R.many,
              side: 'below',
              k: paid.length,
              minTier: 'early',
            },
            evidence: [
              { name: 'Channel', value: s.subject },
              { name: 'Visits', value: sessions },
              { name: 'Arrived on an ad click', value: Number(s.meta?.withClickId ?? 0) },
              { name: R.headline, value: 0 },
              ...(expected != null ? [{ name: 'Expected, estimated from your site’s own rate', value: `${expected} ${R.many}` }] : []),
            ],
            prediction: { metric: `channel.conversion:${s.subject}`, direction: 'up', deltaPct: 0, afterDays: 14 },
          },
        );
      });
  },
};

const unattributed: Rule = {
  id: 'acq.unattributed',
  surface: 'channels',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard: "visits we couldn't place stay unplaced; never assign them to a channel",
  claimType: 'level',
  effort: 'small',
  defaults: { minSessions: 20, minShare: 0.1 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    const s = signal(set, 'attribution.unknown');
    if (!s || s.n < thr('minSessions') || (s.rate ?? 0) < thr('minShare')) return [];
    return [
      candidate(
        {
          ruleId: 'acq.unattributed',
          stableKey: 'acq:unattributed',
          subjectKind: 'site',
          subject: '',
          surface: 'channels',
          severity: 'warn',
          effort: 'small',
        },
        {
          title: 'We cannot say where these visitors came from',
          body: `${full(s.n)} of ${full(s.denominator)} visits (${pct(s.n, s.denominator)}%) did not say where they came from, so every comparison of sources is missing them.`,
          fix: 'Tag the links you share yourself (email footers, social bios, QR codes, partner listings) with where they come from, using utm_source, so these visits get a source.',
          metricName: `${SOURCES.unknown.label} where they came from`,
          metricValue: s.n,
          denominator: s.denominator,
          rate: s.rate,
          confidence: wilsonLower(s.n, s.denominator ?? s.n),
          impactSessions: s.n,
          impactNote: 'visits missing from every channel comparison',
          unit: 'visits',
          test: { claim: 'level', successes: s.n, trials: s.denominator ?? s.n, baseline: thr('minShare'), side: 'above' },
          evidence: [
            { name: `${SOURCES.unknown.label} where they came from`, value: s.n },
            { name: 'Share of all visits', value: `${pct(s.n, s.denominator)}%` },
          ],
          prediction: { metric: 'attribution.unknown', direction: 'down', deltaPct: -30, afterDays: 14 },
        },
      ),
    ];
  },
};

const sourceWin: Rule = {
  id: 'acq.source-win',
  surface: 'analytics',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard: 'a small-sample win is not a trend and never a reason to shift budget',
  claimType: 'level',
  effort: 'small',
  defaults: { minSessions: 8 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    const site = set.conversionRate;
    if (site == null) return [];
    const sources = signalsOf(set, 'utm.conversion').filter((s) => (s.denominator ?? 0) >= thr('minSessions'));
    return sources
      .filter((s) => s.n > 0)
      .filter((s) => wilsonLower(s.n, s.denominator ?? 1) > site)
      .map((s) =>
        candidate(
          {
            ruleId: 'acq.source-win',
            stableKey: `acq:source-win:${s.subject}`,
            subjectKind: 'channel',
            subject: s.subject,
            surface: 'analytics',
            severity: 'win',
            effort: 'small',
          },
          {
            title: `Visitors from “${s.subject}” ${R.did} more often than visitors to your site as a whole`,
            body: `“${s.subject}” sent ${full(s.denominator)} visits and ${full(s.n)} of them ${R.did} — above this site's own rate of ${pct(set.conversions, set.sessions)}% even at the low end of what that sample can support.`,
            fix: `Find out what is being said about you there. It is the only source in this range that beats your own average.`,
            metricName: R.headline,
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: wilsonLower(s.n, s.denominator ?? 1),
            impactSessions: s.n,
            impactNote: `${R.many} from this source`,
            unit: 'visits',
            stakeUnit: R.many, // CVL-846 S20: the stake is the source's results, not its visits
            test: { claim: 'level', successes: s.n, trials: s.denominator ?? 0, baseline: site, basis: 'site', baseN: set.sessions, side: 'above', k: sources.length },
            evidence: [
              { name: 'Source', value: s.subject },
              ...(s.meta?.campaign ? [{ name: 'Campaign', value: String(s.meta.campaign) }] : []),
              { name: 'Visits', value: Number(s.denominator ?? 0) },
              { name: R.headline, value: s.n },
              { name: `Share of all visits that ${R.did}`, value: `${pct(set.conversions, set.sessions)}%` },
            ],
          },
        ),
      );
  },
};

/**
 * Which ad platform a blocked host belongs to.
 *
 * The live finding said "Google and Meta" on every site that tripped it,
 * whatever had actually failed. Naming a platform no row supports is inventing
 * a fact in exactly the way the voice law forbids — the platform IS the
 * finding here, because the fix is a change inside that platform's account.
 * `stepFor` carries each one's own name for the same remedy, so the owner can
 * search for it in the words their agency will use.
 */
const AD_PLATFORM: Array<{ match: RegExp; name: string; step: string }> = [
  {
    match: /googletagmanager|googleads|doubleclick|googlesyndication|adservice|google\.com\/(ccm|rmkt|pagead)/i,
    name: 'Google',
    step: 'in Google Ads (offline conversion import)',
  },
  { match: /connect\.facebook/i, name: 'Meta', step: 'in Meta (the Conversions API)' },
  { match: /analytics\.tiktok/i, name: 'TikTok', step: 'in TikTok (the Events API)' },
];

/** The host on its own. `resource_error` stores a full URL and the query
 *  string on a tag load is noise to everyone who reads this sentence. */
const hostOf = (url: string): string => {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url);
  return (m?.[1] ?? url).replace(/^www\./i, '');
};

const listOf = (parts: string[]): string =>
  parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

const adBlocked: Rule = {
  id: 'health.ad-blocked',
  surface: 'channels',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard:
    'never reconcile our count to the platform figure, never turn blocked loads into a count of people, never imply Convertlyft can serve their tag from the owner’s own domain, never assert what a platform does with the short number inside its own bidding, and never claim our own numbers are unaffected — a blocker that stops their tag can stop ours',
  claimType: 'fact',
  effort: 'medium',
  defaults: { minCount: 20 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    const blocked = signalsOf(set, 'resource.failed').filter((s) => AD_HOST.test(s.subject));
    const total = blocked.reduce((a, s) => a + s.n, 0);
    if (total < thr('minCount')) return [];
    // Only the platforms whose own hosts are in the evidence get named.
    const hit = AD_PLATFORM.filter((p) => blocked.some((s) => p.match.test(s.subject)));
    const names = listOf(hit.map((p) => p.name));
    const who = names || 'The ad platforms you use';
    const steps = hit.length > 0 ? listOf(hit.map((p) => p.step)) : 'each platform has its own name for it';
    const worst = [...blocked].sort((a, b) => b.n - a.n)[0];
    return [
      candidate(
        {
          ruleId: 'health.ad-blocked',
          stableKey: 'health:ad-blocked',
          subjectKind: 'site',
          subject: '',
          surface: 'channels',
          severity: 'info',
          effort: 'medium',
        },
        {
          title: `${who} cannot see part of what happens on your site`,
          body:
            `Their tracking scripts failed to load ${full(total)} times in this range` +
            (worst ? ` — ${hostOf(worst.subject)} was ${full(worst.n)} of them` : '') +
            `. That is what an ad blocker looks like: ${aOrAn(R.one)} that happens during a blocked visit never reaches ${who || 'the platform'}, so the numbers in their own dashboards are lower than what actually happened. ` +
            `Convertlyft's own numbers, everywhere in this dashboard, come through a different route, so these failures are not in them — though we cannot promise nobody blocks us too, and a visitor who blocks us is one we do not see at all. ` +
            `We cannot tell you how many people sit behind those ${full(total)} failures — a blocked script does not report itself, so this is a count of failed loads and nothing more.`,
          fix:
            `Ask whoever runs your ads to send ${R.many} to ${who || 'the platform'} from your server instead of from the browser — ${steps}. A blocker sits in the visitor's browser and cannot stop your server, so the platform gets told about the ${R.many} those blocked visits would otherwise have hidden. ` +
            `Convertlyft does not set that up for you and does not serve their tag from your own domain, so this is a change inside the ad account, not a switch here.`,
          metricName: 'Blocked tag loads',
          metricValue: total,
          denominator: null,
          rate: null,
          // A count with no denominator gets the count's own certainty, not a
          // flat 1. We are sure the loads failed; we are not sure of anything
          // else, and `confidence: 1` reads as if we were.
          confidence: countConfidence(total),
          impactSessions: 0,
          impactNote: 'a reporting difference on the ad platform, not visitors you lost',
          evidence: [
            ...blocked.slice(0, 5).map((s) => ({ name: trunc(s.subject, 60), value: s.n })),
            { name: 'Platforms affected', value: names || 'unrecognised host' },
          ],
        },
      ),
    ];
  },
};

const conversionTrend: Rule = {
  id: 'acq.conversion-trend',
  surface: 'home',
  lane: 'paid',
  evidenceClass: 'measured',
  refusalGuard: 'report the interval and name the confounders; never claim a cause',
  claimType: 'change',
  effort: 'medium',
  defaults: { minSessions: 60, minDrop: 25 },
  fire(set, thr) {
    const R = resultsOf(set); // owner words: the site's own result (a sale, an enquiry, a sign-up)
    if (set.sessions < thr('minSessions')) return [];
    const channels = signalsOf(set, 'channel.conversion').filter(
      (s) => (s.denominator ?? 0) >= 20 && s.priorRate != null && s.rate != null,
    );
    const worst = channels
      .map((s) => ({ s, drop: deltaPct(s.rate!, s.priorRate!) ?? 0 }))
      .filter((x) => x.drop <= -thr('minDrop'))
      .sort((a, b) => a.drop - b.drop)[0];
    if (!worst) return [];
    const { s, drop } = worst;
    // #4: the comparison window is the 28 days before this week when tiers are
    // on, and the week before when they are off. The sentence says which.
    const longer = set.priorDays != null && set.priorDays !== set.days;
    const priorDen = s.priorDenominator ?? Math.round((s.priorN ?? 0) / (s.priorRate || 1));
    return [
      candidate(
        {
          ruleId: 'acq.conversion-trend',
          stableKey: `acq:trend:${s.subject}`,
          subjectKind: 'channel',
          subject: s.subject,
          surface: 'home',
          severity: 'warn',
          effort: 'medium',
        },
        {
          title: `Fewer visits from ${sourceWord(s.subject)} end in ${aOrAn(R.one)} than last period`,
          body: `${pct(s.n, s.denominator)}% of ${full(s.denominator)} visits from ${sourceWord(s.subject)} ended in ${aOrAn(R.one)}, against ${Math.round((s.priorRate ?? 0) * 100)}% in the period before — ${Math.abs(drop)}% down. ${longer ? `The earlier figure is the ${set.priorDays} days before this week, as a rate; nothing else about this comparison is adjusted.` : 'Both windows are the same length; nothing else about this comparison is adjusted.'}`,
          // No pointer: the Tasks page keeps no change markers.
          fix: `Check what changed between the two periods — a new page, a price, a new ad — and start there.`,
          metricName: `${s.subject}: share of visits that ${R.did}`,
          metricValue: s.n,
          denominator: s.denominator,
          rate: s.rate,
          confidence: wilsonLower(s.n, s.denominator ?? 1),
          impactSessions: Math.round(((s.priorRate ?? 0) - (s.rate ?? 0)) * (s.denominator ?? 0)),
          impactNote: `${R.many} below the previous period at the same traffic`,
          unit: 'visits',
          stakeUnit: R.many, // CVL-846 S20: the stake is results lost, not visits
          test: {
            claim: 'change',
            now: [s.n, s.denominator ?? 0],
            prior: [s.priorN ?? 0, priorDen],
            side: 'down',
            k: channels.length,
          },
          evidence: [
            { name: 'Channel', value: s.subject },
            { name: 'This period', value: `${s.n} of ${s.denominator}` },
            { name: 'Previous period rate', value: `${Math.round((s.priorRate ?? 0) * 100)}%` },
          ],
          prediction: { metric: `channel.conversion:${s.subject}`, direction: 'up', deltaPct: Math.abs(drop), afterDays: 14 },
        },
      ),
    ];
  },
};

export const ACQUISITION_RULES: Rule[] = [
  conversionMapping,
  siteType,
  paidNoConversion,
  unattributed,
  sourceWin,
  adBlocked,
  conversionTrend,
];
