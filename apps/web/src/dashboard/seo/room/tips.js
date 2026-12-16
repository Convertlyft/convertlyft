// Touch-ups #17 — the "?" beside every SEO screen, tab and settings section: one
// plain sentence saying what it shows and where the figures come from (measured
// by Google or us, read from a stored crawl, or the data source's estimate).
// No numbers here: a tip never states a figure it cannot back.
import { SEO_ROOM } from '../../../../../../packages/db/src/owner-words';

/** By room view (nav.js), the screen header's tip. */
export const VIEW_TIPS = {
  dashboard: 'How your site is doing in search: clicks are measured by Google Search Console, the rest comes from your crawl and your own rank checks.',
  keywords: 'The searches you track or may want to, with volume and difficulty as the data source estimates them and clicks from Search Console when it is connected.',
  competitors: 'Sites that rank for the same searches as you, taken from the search results your rank checks already read.',
  opportunities: 'Pages to improve or create, ranked by search volume, how winnable the search is and how close it is to a sale; the search figures are the data source’s estimates.',
  rank: 'Where your tracked searches rank, from scheduled checks of the search results, each with its date.',
  audit: 'What the last crawl of your own site found, read page by page from the pages we fetched.',
  indexing: 'Your sitemaps as Google reports them, Google’s own checks of your pages, and links to request indexing yourself in Search Console.',
  drafts: 'Page text suggested from a brief for you to review; AI writes it, so check every line before you publish.',
  research: 'Look up any search to see its volume, difficulty and intent; every figure is the data source’s estimate.',
  domain: 'What any domain ranks for and where its traffic comes from; traffic is the data source’s estimate, not a count.',
  backlinks: 'Sites that link to yours, read from a link database and checked on the date shown.',
  ai: 'Whether AI assistants name your site when people ask about what you sell; answers come from the sample the data source holds.',
  settings: 'Your site, market, crawl, Search Console, reports, agent setup and indexing, kept in one place.',
};

/** By ContentCard `label`, then tab value. A label from owner-words is keyed by the same word, so a rename keeps its tips. */
export const TAB_TIPS = {
  Dashboard: {
    overview: 'The headline figures for your site, compared with the previous period.',
    'search-console': 'Clicks and impressions measured by Google Search Console for your site.',
  },
  Competitors: {
    domains: 'Sites that rank for your tracked searches, taken from the search results your rank checks read.',
    pages: 'The rival pages that recently ranked on your money keywords.',
    local: 'Businesses seen in the map results for your tracked searches.',
    compare: 'Your ranking beside each rival you use, on the same searches.',
    clients: 'The same rivals across the sites you manage.',
  },
  'Site audit': {
    issues: 'Problems found on the pages of the last crawl, most serious first.',
    pages: 'Every page the last crawl read, with what was found on it.',
    history: 'Past crawls of your site and what changed between them.',
    speed: 'Lighthouse lab tests of your pages on a phone and a computer, with real-visitor data from Chrome where it has any.',
    advanced: 'Whether AI crawlers can reach your site, and what your server logs show.',
  },
  [SEO_ROOM.researchBacklinks]: {
    referring: 'Sites that link to yours, from the stored list; counts are the data source’s, with their date.',
    backlinks: 'Individual links to your site, from the stored list.',
    'top-pages': 'The pages of yours that other sites link to most.',
    'link-gap': 'Sites that link to your rivals but not to you, as the data source reports them.',
  },
  'AI visibility': {
    mentions: 'Answers the data source tracked that name your site; a sample, not every answer an assistant gives.',
    prompts: 'Questions you ask the assistants yourself, with each answer side by side.',
  },
  'Keyword research results': {
    ideas: 'Ideas around your keyword, with the data source’s monthly volume estimates.',
    related: 'Searches closely related to your keyword, with estimated volume and difficulty.',
    questions: 'The question-shaped searches among the phrase matches for your keyword.',
  },
  'Domain overview': {
    keywords: 'Searches the domain ranks for, with the data source’s estimated traffic for each.',
    pages: 'The domain’s pages, grouped from those searches with their estimated traffic added up.',
    competitors: 'Rivals are not part of a lookup; your own rivals are worked out on the Competitors screen.',
  },
  'Position distribution': {
    dist: 'How your tracked searches spread across the ranking bands, check by check.',
  },
};

/** Settings sections, by section id. */
export const SETTINGS_TIPS = {
  site: 'The site, market and brand words every other screen reads from; you set them, we do not guess them.',
  crawl: 'When and how deep your site is crawled; the audit reads whatever the last crawl fetched.',
  'search-console': 'Whether Google Search Console is connected; its clicks and impressions are measured by Google.',
  reports: 'The reports made from your crawls, and how they are shared and branded.',
  agent: 'How to let an AI assistant read your SEO data, and what it is allowed to do.',
  indexing: 'Pages on your site that tell Google not to index them, as the last crawl found them.',
};

/** The competitor brief's sections, by title (a count in brackets is dropped). */
export const BRIEF_TIPS = {
  "What top pages do that you don't": 'What most of the pages that rank for this search have in common, read from the pages we could fetch.',
  'Keywords to add': 'Searches the ranking pages cover that yours does not, with volume as the data source’s estimate.',
  'Suggested for your page': 'Page text written by AI from the pages we read; check every line before you publish.',
  'New pages to make': 'Related searches that a page of their own could answer.',
};
