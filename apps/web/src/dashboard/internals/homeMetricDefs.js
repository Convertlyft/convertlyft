// Home's tiles: what each metric is called, what it counts and the words its hover text says (split out of
// homeMetrics.js at the 500-line limit, CVL-388 #1161; homeMetrics.js re-exports both, so importers are unchanged).

import { RESULTS, ROOMS, SHELL, SOURCES, aOrAn } from '../../../../../packages/db/src/owner-words';

// A part of the visits (a channel or a device): never coloured, its tile says
// what share of the visits it is, and it has a chart by day.
const part = (label, series, noun, chart, tip) => ({ label, series, neutral: true, share: true, noun, chart, tip });

export const METRICS = {
  sessions: {
    label: 'Visits',
    series: 'sessions',
    noun: ['visit', 'visits'],
    chart: 'Visits per day',
    tip: 'A visit is one stay on your site. Someone who comes back later starts a new visit.',
  },
  paid: {
    label: SOURCES.paid.label,
    series: 'channelPaid',
    neutral: true,
    share: true,
    noun: ['visit from paid ads', 'visits from paid ads'],
    chart: 'Visits from paid ads per day',
    tip: 'Visits that arrived from an ad click. More or fewer is not good or bad on its own, so this is never coloured.',
  },
  conversions: {
    label: RESULTS.unknown.headline,
    series: 'conversions',
    noun: [RESULTS.unknown.one, RESULTS.unknown.many],
    chart: `${RESULTS.unknown.headline} per day`,
    tip: `A visit that reached the step set up to count as ${aOrAn(RESULTS.unknown.one)}. Each visit counts once.`,
  },
  // CVL-388 S10: the result over the visits, said with both counts. Its label follows the site's
  // type (metricFor); a per-day percentage on the chart; compared in percentage points.
  resultRate: {
    label: `${RESULTS.unknown.headline} rate`,
    series: 'resultRate',
    rate: true,
    noun: ['of visits', 'of visits'],
    chart: `${RESULTS.unknown.headline} rate per day, %`,
    tip: `The share of visits that reached the step set up to count as ${aOrAn(RESULTS.unknown.one)}.`,
  },
  // CVL-388 S10: organic search whose engine was Google (/summary's per-day google, 0370's labels).
  google: part('From Google', 'google', ['visit from Google search', 'visits from Google search'], 'Visits from Google search per day',
    'Visits from Google’s search results without an ad click. Other search engines and ads are not in it.'),
  // The rest are what /summary's daily arrays already carry (Edit tiles, 2026-10-12).
  // Never coloured: more or fewer is not good or bad on its own. `share` marks a
  // count that is a part of the visits, so its tile says which visits it is a part of.
  orders: {
    label: 'Orders',
    series: null, // /summary gives the window's order count only, no day-by-day.
    neutral: true,
    noun: ['order', 'orders'],
    chart: 'Orders',
    // CVL-388 unstitched orders: an order the shop sent with no visit is still an order (unstitched-orders-sql.mjs).
    tip: 'Visits that reached the purchase step, plus orders your shop sent with no visit to tie them to (a draft order made in Shopify, or a checkout on another device). Needs purchase tracking to be set up for this site.',
  },
  direct: {
    label: SOURCES.direct.label,
    series: 'channelDirect',
    neutral: true,
    share: true,
    noun: ['direct visit', 'direct visits'],
    chart: 'Direct visits per day',
    tip: 'Visits that arrived with no site or ad we could see. More or fewer is not good or bad on its own, so this is never coloured.',
  },
  // Every channel the Analytics channel table counts (2026-10-13), by the same
  // expression (apps/web/channel-sql.mjs); each tip names that room's row.
  organic: part(SOURCES.organic_search.label, 'channelOrganic', [`visit from ${SOURCES.organic_search.label}`, `visits from ${SOURCES.organic_search.label}`], `Visits from ${SOURCES.organic_search.label} per day`,
    `Visits from a search engine’s results (Google, Bing and others) without an ad click, shown as ${SOURCES.organic_search.label} in ${ROOMS.analytics.menu}.`),
  social: part(SOURCES.social.label, 'channelSocial', ['visit from social media', 'visits from social media'], 'Visits from social media per day',
    'Visits from Facebook, Instagram, X, LinkedIn, YouTube, TikTok, Reddit, Pinterest or WhatsApp, or from a link tagged as social.'),
  aiAssistants: part(SOURCES.llm_referral.label, 'channelAi', ['visit from an AI assistant', 'visits from AI assistants'], 'Visits from AI assistants per day',
    `Visits from a link in an answer from ChatGPT, Perplexity, Claude, Copilot or Gemini, or a link tagged with one of them, shown as ${SOURCES.llm_referral.label} in ${ROOMS.analytics.menu}.`),
  referral: part(SOURCES.referral.label, 'channelReferral', ['visit from another website', 'visits from other websites'], 'Visits from other websites per day',
    `Visits from a link on another website, shown as ${SOURCES.referral.label} in ${ROOMS.analytics.menu}.`),
  email: part(SOURCES.email.label, 'channelEmail', ['visit from email', 'visits from email'], 'Visits from email per day',
    'Visits from an email: a link tagged as email, a Mailchimp link or a webmail site.'),
  campaign: part(SOURCES.campaign.label, 'channelCampaign', ['visit from a tagged link', 'visits from tagged links'], 'Visits from tagged links per day',
    `Visits through a tagged link not marked as an ad, an email, social media or an AI chat, shown as ${SOURCES.campaign.label} in ${ROOMS.analytics.menu}.`),
  sourceUnrecorded: part(SOURCES.unknown.label, 'channelUnrecorded', ['visit with no source recorded', 'visits with no source recorded'],
    'Visits with no source recorded per day', `Visits where we didn’t get where the person came from, shown as ${SOURCES.unknown.label} in ${ROOMS.analytics.menu}.`),
  // The key stays 'other' so a saved choice of it still resolves (homeTiles.js).
  other: part('Everything else', 'channelOther', ['visit from other sources', 'visits from other sources'], 'Visits from other sources per day',
    'Visits not from paid ads, direct or search: social, AI tools, other websites, email, campaign links, browsers that named themselves as AI tools, and visits whose source was not recorded.'),
  phone: part('Phones & tablets', 'devicePhone', ['visit from a phone or tablet', 'visits from phones and tablets'], 'Visits from phones and tablets per day',
    'Visits from a phone or a tablet, counted together.'),
  desktop: {
    label: SHELL.computers,
    series: 'deviceDesktop',
    neutral: true,
    share: true,
    noun: ['visit from a computer', `visits from ${SHELL.computers.toLowerCase()}`],
    chart: `Visits from ${SHELL.computers.toLowerCase()} per day`,
    tip: 'Visits counted as coming from a computer. More or fewer is not good or bad on its own, so this is never coloured.',
  },
  deviceUnrecorded: part('Device not recorded', 'deviceUnrecorded', ['visit with no device recorded', 'visits with no device recorded'],
    'Visits with no device recorded per day', 'Visits where we didn’t get what kind of device the person used, or it was not a phone, tablet or computer (a TV or games console, for example).'),
  events: {
    label: 'Tracked events',
    series: 'events',
    neutral: true,
    noun: ['event', 'events'],
    chart: 'Tracked events per day',
    tip: 'Everything the tag recorded on this site. One visit can record many, so this is not a count of visits.',
  },
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** A metric as this site names it: the result and its rate take the words of the site's type (RESULTS). */
/** @param {string} key @param {string | null} [siteType] */
export function metricFor(key, siteType) {
  const m = METRICS[key];
  if (key !== 'conversions' && key !== 'resultRate') return m;
  const w = RESULTS[siteType] ?? RESULTS.unknown;
  // R-S10-D03: the hover text says the site's own word too (a shop's Sales tile said "sale or enquiry").
  if (key === 'conversions') return { ...m, label: w.headline, noun: [w.one, w.many], chart: `${w.headline} per day`, tip: `A visit that reached the step set up to count as ${aOrAn(w.one)}. Each visit counts once.` };
  // "sale or enquiry rate" reads badly: the mixed words keep their headline.
  const label = w.one.includes(' or ') ? `${w.headline} rate` : `${cap(w.one)} rate`;
  return { ...m, label, chart: `${label} per day, %`, tip: `The share of visits that reached the step set up to count as ${aOrAn(w.one)}.` };
}
