/**
 * THE SEARCH PROJECTIONS: how the SEO readers (cvl_seo_rank, cvl_seo_keywords, cvl_seo_competitors,
 * cvl_seo_backlinks, cvl_seo_audit, cvl_seo_ai) become citations. Split out of `ask-metrics.ts` at the 500-line
 * ceiling (CVL-770, 3 Nov), by domain as `ask-metrics-friction.ts` was, unchanged but for pitch Q7's audit rows.
 */
import type { ToolProjection } from './ask-metrics.ts';

/** A position is a NUMBER or it is a WORD. Cited as 0, "not seen within the
 *  depth we paid for" would read as rank zero — the best possible position
 *  rather than the absence of one. */
const ranked = (row: Record<string, unknown>): boolean => typeof row.position === 'number';
const unranked = (row: Record<string, unknown>): boolean => !ranked(row);

/** CVL-901: the device a rank reading was checked on, as an owner says it. The tool stores desktop and mobile. */
export const RANK_DEVICE_WORDS: Readonly<Record<string, string>> = { desktop: 'a computer', mobile: 'a phone' };

export const SEO_METRICS: Readonly<Record<string, ToolProjection>> = {
  cvl_seo_rank: {
    scalars: [
      { id: 'seorank.latest_run', field: 'latestRunDate', unit: 'date', label: 'Newest rank check' },
      // CVL-904: the market the cited readings are from, named once.
      { id: 'seorank.market', field: 'market.name', unit: 'text', label: 'Market checked' },
    ],
    lists: [
      {
        source: 'positions',
        prefix: 'seorank.',
        // CVL-901: positions holds every tracked device's reading of a search, the computer's first. The answer says
        // in `device` which one its rows are about (the market's primary, or the one asked for): those are cited, each
        // with its device, so no search is read out twice and a computer's position is never taken for the phone's.
        // An answer or a reading that names no device is cited as before.
        // CVL-904: the same for markets. positions holds every market's readings too; the answer names its own in
        // `market`, and only that market's are cited. An answer or a reading that names no market is cited as before.
        where: (row, payload) => {
          const p = payload as { device?: unknown; market?: { locationCode?: unknown; languageCode?: unknown } | null } | null;
          const about = p?.device;
          const market = p?.market;
          const sameMarket = market?.locationCode == null || row.locationCode == null
            || (row.locationCode === market.locationCode && row.languageCode === market.languageCode);
          return sameMarket && (about == null || row.device == null || row.device === about);
        },
        columns: [
          { suffix: '_keyword', field: 'keyword', unit: 'text', label: 'Tracked keyword' },
          { suffix: '_device', field: 'device', unit: 'text', label: 'Checked on', words: RANK_DEVICE_WORDS },
          { suffix: '_position', field: 'position', unit: 'count', label: 'Its position', when: ranked },
          // RANK_WORDS keeps the honesty model: "not seen in the results we
          // checked" is an observation, and is never "not ranking".
          { suffix: '_status', field: 'standing', unit: 'text', label: 'Its standing', when: unranked },
        ],
      },
    ],
  },

  cvl_seo_keywords: {
    scalars: [
      { id: 'seokw.seed', field: 'latest.seed', unit: 'text', label: 'Research seed' },
      { id: 'seokw.taken_on', field: 'latest.takenOn', unit: 'date', label: 'When it was pulled' },
      {
        // Backlog 7: the grid is paged, so the count is the stored one, not this page's length.
        id: 'seokw.results',
        field: 'latest.results_count',
        unit: 'count',
        label: 'Keywords in the grid',
      },
    ],
    // Volume, difficulty and intent are what a keyword decision is made of. A
    // grid the model can only count is a grid it cannot discuss.
    lists: [
      {
        source: 'latest.results',
        prefix: 'seokw.',
        columns: [
          { suffix: '_keyword', field: 'keyword', unit: 'text', label: 'Keyword' },
          { suffix: '_volume', field: 'volume', unit: 'count', label: 'Approximate monthly searches' },
          { suffix: '_difficulty', field: 'kd', unit: 'count', label: 'Keyword difficulty' },
          { suffix: '_cpc', field: 'cpc', unit: 'usd', label: 'Cost per click, as the vendor prices it' },
          { suffix: '_intent', field: 'intent', unit: 'text', label: 'Search intent' },
        ],
      },
    ],
  },

  cvl_seo_competitors: {
    lists: [
      {
        source: 'competitors',
        prefix: 'seocomp.',
        columns: [
          { suffix: '_domain', field: 'domain', unit: 'text', label: 'Competitor domain' },
          { suffix: '_tier', field: 'how_tiered', unit: 'text', label: 'How it is tiered' },
        ],
      },
    ],
  },

  cvl_seo_backlinks: {
    scalars: [
      { id: 'seolinks.taken_on', field: 'snapshots.0.takenOn', unit: 'date', label: 'Newest backlink snapshot' },
      { id: 'seolinks.backlinks', field: 'snapshots.0.backlinks', unit: 'count', label: 'Backlinks counted' },
      {
        id: 'seolinks.referring_domains',
        field: 'snapshots.0.referringDomains',
        unit: 'count',
        label: 'Referring domains',
      },
    ],
    lists: [
      {
        source: 'linkGaps',
        prefix: 'seolinks.gap_',
        columns: [
          { suffix: '_domain', field: 'referringDomain', unit: 'text', label: 'Links to rivals, not here' },
        ],
      },
    ],
  },

  cvl_seo_audit: {
    scalars: [
      // CVL-770 (pitch Q7): `run` is the crawl the findings come from in Ask's view (ask-seo-view.ts), the latest full one.
      { id: 'seoaudit.finished_at', field: 'run.finished_at', unit: 'date', label: 'When the crawl behind this audit finished' },
      // S50: the crawler's own count of the pages it retrieved, from the
      // summary. Never the length of `latest.pages` — a crawl stored from S50
      // on keeps its rows on the crawler and that list is null, and a length
      // counted rows (redirects and PDFs too) under the word "pages" anyway.
      { id: 'seoaudit.pages', field: 'run.pages_crawled', unit: 'count', label: 'Pages scanned' },
      // The crawler's own score, as it displays it ("not scored" is null, never a number we made up).
      // Q7 live (4 Nov): the score as a number, its scale and its weakest pillar, each its own figure, so an answer says
      // "100 out of 100; weakest area: Reach 98" (it read "100 — weakest: Reach 98 out of 100"). A run the crawler did not
      // score says so in its own words (score_note), with no number and no scale.
      { id: 'seoaudit.score', field: 'run.score_value', unit: 'count', label: 'Site audit score' }, // Ask Lead (#2231): ", out of 100" here primed "out of one hundred"; the scale is score_of
      { id: 'seoaudit.score_of', field: 'run.score_of', unit: 'count', label: 'The most the audit score can be' },
      { id: 'seoaudit.weakest', field: 'run.score_weakest', unit: 'text', label: 'The weakest part of the score, and its own score' },
      { id: 'seoaudit.score_note', field: 'run.score_note', unit: 'text', label: 'What the audit says instead of a score' },
    ],
    lists: [
      {
        // CVL-770 (pitch Q7): what the crawl found, in the room's fix-first order: the crawler's title, and how many pages.
        source: 'problems',
        prefix: 'seoaudit.issue_',
        columns: [
          { suffix: '_title', field: 'title', unit: 'text', label: 'A problem the crawl found' },
          { suffix: '_pages', field: 'pages', unit: 'count', label: 'Pages it is on' },
          // Pitch Q7 live (4 Nov): "I can't see which pages" while the run names them. The run's own first sample, never
          // made up: a problem with none has no page reading.
          { suffix: '_path', field: 'sample_paths.0', unit: 'text', label: 'One page it is on' },
        ],
      },
      {
        // Backlog 1: the summary's busiest pages (the blob's pixel.paths, top ten by sessions).
        source: 'top_pages.pages',
        prefix: 'seoaudit.',
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'Page people land on' },
          { suffix: '_sessions', field: 'sessions', unit: 'count', label: 'Visits there, four weeks' },
        ],
      },
    ],
  },

  cvl_seo_ai: {
    lists: [
      {
        source: 'byPlatform',
        prefix: 'seoai.',
        columns: [
          { suffix: '_platform', field: 'platform', unit: 'text', label: 'AI platform' },
          { suffix: '_asked', field: 'total', unit: 'count', label: 'Questions tracked there' },
          { suffix: '_mentioned', field: 'mentioned', unit: 'count', label: 'Answers that mentioned this site' },
        ],
      },
    ],
  },
};
