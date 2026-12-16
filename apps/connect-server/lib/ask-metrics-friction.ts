/**
 * THE FRICTION PROJECTIONS — split out of `ask-metrics.ts` at the 500-line
 * ceiling (2026-08-31), the same way `catalogue.ts` split by domain rather than
 * by line count. Splitting on DOMAIN survives the next reading; splitting on
 * length means splitting again next month.
 *
 * These describe how `cvl_dead_clicks`, `cvl_rage_clicks` and
 * `cvl_form_friction` become citations. The readings themselves are
 * `apps/mcp-server/lib/tools/friction.ts`; why they exist at all is
 * `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §5.1.
 */
import type { ToolProjection } from './ask-metrics.ts';

export const FRICTION_METRICS: Readonly<Record<string, ToolProjection>> = {
  /*
   * AN EXPERIMENT'S ARMS, AND ITS VERDICT AS A QUOTED SENTENCE.
   *
   * `verdict_line` is projected as TEXT on purpose. The narration must quote
   * our reading rather than compose its own from two rates — a model shown 10%
   * against 10.8% calls that a win every time, and §6.7 exists because it is
   * not one. Citing the sentence means the gate renders OUR words.
   */
  cvl_experiment_results: {
    scalars: [
      { id: 'exp.name', field: 'experiment', unit: 'text', label: 'Experiment' },
      { id: 'exp.status', field: 'status', unit: 'text', label: 'Its state' },
      { id: 'exp.verdict', field: 'verdict_line', unit: 'text', label: 'What it shows so far' },
    ],
    lists: [
      {
        source: 'arms',
        prefix: 'exp.',
        columns: [
          { suffix: '_arm', field: 'arm', unit: 'text', label: 'Arm' },
          { suffix: '_exposed', field: 'exposed', unit: 'count', label: 'People who saw it' },
          { suffix: '_converted', field: 'converted', unit: 'count', label: 'People who did the goal' },
          { suffix: '_rate', field: 'rate', unit: 'percent', label: 'Rate for this arm' },
        ],
      },
    ],
  },

  // CVL-774 (owner, 3 Nov: "the pages people leave on most"): the Journeys page's read lists pages by views; Ask lists
  // them by visits that left the site from each, most first. `exits.`: cvl_page_attention owns `pages.`.
  cvl_paths: {
    lists: [
      {
        source: 'pages',
        prefix: 'exits.',
        most: 'left_site',
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'Page' },
          { suffix: '_left', field: 'left_site', unit: 'count', label: 'Visits that left the site from this page' },
          { suffix: '_views', field: 'views', unit: 'count', label: 'Times the page was seen' },
        ],
      },
    ],
  },

  /*
   * THE FOLD READING. `scroll_depth_median` is how far down a typical visitor
   * reads, and it is the figure a fold argument stands on — the owner's own
   * example being a call-to-action at 70% scroll depth. The SAMPLE COUNT is
   * projected beside it deliberately: a median over four pageleaves is not a
   * finding, and a sentence that quotes the depth without the sample is one the
   * reader cannot judge.
   */
  cvl_page_attention: {
    scalars: [{ id: 'pages.count', field: 'pages_found', unit: 'count', label: 'Pages with activity' }],
    lists: [
      {
        source: 'pages',
        prefix: 'pages.',
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'Page' },
          { suffix: '_views', field: 'views', unit: 'count', label: 'Views' },
          { suffix: '_depth', field: 'scroll_depth_median', unit: 'percent', label: 'How far down a typical visitor scrolls' },
          { suffix: '_depth_samples', field: 'scroll_samples', unit: 'count', label: 'Readings behind that depth' },
          { suffix: '_engaged', field: 'engaged_ms_median', unit: 'ms', label: 'Time a typical visitor stays' },
        ],
      },
    ],
  },

  /*
   * THE FRICTION READINGS (2026-08-31).
   *
   * `label` and `path` ride as `text` so the narration can name the element and
   * the page it is on — a selector is not words, so `target_label` is preferred
   * over it in the tool. `element` is NOT projected: `button.hero-cta` in
   * owner-facing prose is our debugger. CVL-770 (owner, 3 Nov: "div.wrap"): the
   * label still falls back to a selector when the element has no text, so the
   * row cites `named`, the owner's words for it (ask-element-words.ts).
   *
   * AND THE TWO COUNTS ARE DELIBERATELY NAMED APART. `cvl_rage_clicks` cites
   * BURSTS and `cvl_dead_clicks` cites CLICKS, off the same stored column, so a
   * sentence cannot quietly report five clicks in 400ms as five events.
   */
  cvl_dead_clicks: {
    scalars: [
      { id: 'dead.people', field: 'total_people', unit: 'count', label: 'People who clicked or swiped something that did nothing' },
      { id: 'dead.targets', field: 'targets_found', unit: 'count', label: 'Elements that went unanswered' },
    ],
    lists: [
      {
        source: 'targets',
        prefix: 'dead.',
        columns: [
          { suffix: '_label', field: 'named', unit: 'text', label: 'The element' },
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page it is on' },
          { suffix: '_clicks', field: 'clicks', unit: 'count', label: 'Clicks that got no answer' },
          // #1230: dead swipes ride apart from clicks; the two need different fixes.
          { suffix: '_swipes', field: 'swipes', unit: 'count', label: 'Swipes that moved nothing' },
          { suffix: '_people', field: 'people', unit: 'count', label: 'People who hit it' },
          // CVL-770 item 2: the change to make, our own words (ask-element-words.ts FRICTION_FIX), quoted whole.
          { suffix: '_fix', field: 'fix', unit: 'text', label: 'What to change' },
        ],
      },
    ],
  },

  cvl_rage_clicks: {
    scalars: [
      { id: 'rage.people', field: 'total_people', unit: 'count', label: 'People clicking in frustration' },
      { id: 'rage.targets', field: 'targets_found', unit: 'count', label: 'Elements being hammered' },
    ],
    lists: [
      {
        source: 'targets',
        prefix: 'rage.',
        columns: [
          { suffix: '_label', field: 'named', unit: 'text', label: 'The element being hammered' },
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page it is on' },
          { suffix: '_bursts', field: 'bursts', unit: 'count', label: 'Bursts of repeated clicking' },
          { suffix: '_people', field: 'people', unit: 'count', label: 'People who did it' },
          { suffix: '_fix', field: 'fix', unit: 'text', label: 'What to change' },
        ],
      },
    ],
  },

  cvl_form_friction: {
    scalars: [{ id: 'forms.count', field: 'forms_found', unit: 'count', label: 'Forms with activity' }],
    lists: [
      {
        source: 'forms',
        prefix: 'forms.',
        columns: [
          { suffix: '_name', field: 'named', unit: 'text', label: 'Form' },
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page it is on' },
          { suffix: '_starts', field: 'starts', unit: 'count', label: 'Visits that started it' },
          { suffix: '_submits', field: 'submits', unit: 'count', label: 'Visits that sent it' },
          { suffix: '_abandoned', field: 'abandoned', unit: 'count', label: 'Started and never submitted' },
          { suffix: '_rate', field: 'completion_rate', unit: 'percent', label: 'Completion rate', transform: 'pct' },
        ],
      },
    ],
  },

  /**
   * WHICH PAGES THE CONVERTED SESSIONS CAME FROM (2026-09-01).
   *
   * Added the same hour the reading was, because a tool with no rows here
   * produces no citations, and gate rule (a) turns that into a refusal of every
   * numeral in the answer — the assistant would have gone from "we don't have
   * that breakdown" to "I can't say", which is not an improvement.
   *
   * The rate is stored as a FRACTION and cited as a percent; `pct` is a change
   * of scale, not arithmetic.
   */
  cvl_page_conversions: {
    scalars: [
      // `conv.`, NOT `pages.`: cvl_page_attention already owns that prefix, and
      // two tools writing `pages.0_path` onto one sheet would let a sentence
      // pair a path from one reading with a number from the other.
      { id: 'conv.attribution', field: 'attribution', unit: 'text', label: 'How a sale or enquiry is credited to a page' },
    ],
    lists: [
      {
        source: 'pages',
        prefix: 'conv.',
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page people landed on' },
          { suffix: '_sessions', field: 'sessions', unit: 'count', label: 'Visits that started here' },
          // BOTH COUNTS, NAMED. The product has two definitions of a converted
          // session and they differ threefold on real data; a single citation
          // would contradict whichever screen the owner opened next.
          { suffix: '_purchases', field: 'purchase_sessions', unit: 'count', label: 'Of those, visits that reached the buying step' },
          { suffix: '_goals', field: 'goal_sessions', unit: 'count', label: 'Of those, visits that bought or got in touch' },
          { suffix: '_purchase_rate', field: 'purchase_rate', unit: 'percent', label: 'Purchase rate for this page', transform: 'pct' },
          { suffix: '_goal_rate', field: 'goal_rate', unit: 'percent', label: 'Goal rate for this page', transform: 'pct' },
          { suffix: '_pageviews', field: 'pageviews', unit: 'count', label: 'Times the page was seen' },
        ],
      },
    ],
  },

  /*
   * THE SITE ITSELF (2026-09-01). `site.` and `page.` are new prefixes — the
   * collision pin (`ask-metrics.test.ts`) guards them — so a path from a crawl
   * row can never pair with a number from another reading.
   *
   * `cvl_page_content` projects the page's TEXT fields as `text` citations:
   * title, description, H1 and the body are quoted whole through the gate,
   * never recomposed. A narration that paraphrases a title into a new one is
   * a narration writing copy, and the content lane exists for that.
   */
  cvl_site_pages: {
    scalars: [
      { id: 'site.total', field: 'total', unit: 'count', label: 'Pages crawled' },
      { id: 'site.crawled_at', field: 'crawled_at', unit: 'date', label: 'When the crawl ran' },
    ],
    lists: [
      {
        source: 'pages',
        prefix: 'site.',
        // EVERY PAGE, NOT THE FIRST FIVE (see `ListSpec.rows`), and four
        // columns rather than six so the whole inventory costs about what
        // five wide rows did: the H1 and the worst-finding word are on
        // `cvl_page_content` for the page the person then asks about.
        rows: 60,
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page' },
          { suffix: '_title', field: 'title', unit: 'text', label: 'Its title tag' },
          { suffix: '_words', field: 'words', unit: 'count', label: 'Words on it' },
          { suffix: '_issues', field: 'issues', unit: 'count', label: 'Technical problems on it' },
        ],
      },
    ],
  },
  cvl_page_content: {
    scalars: [
      { id: 'page.path', field: 'path', unit: 'text', label: 'The page' },
      { id: 'page.title', field: 'title', unit: 'text', label: 'Its title tag' },
      { id: 'page.description', field: 'description', unit: 'text', label: 'Its meta description' },
      { id: 'page.h1', field: 'h1', unit: 'text', label: 'Its H1' },
      { id: 'page.text', field: 'text', unit: 'text', label: 'What the page says' },
      { id: 'page.words', field: 'words', unit: 'count', label: 'Words on it' },
    ],
    lists: [
      {
        source: 'issues',
        prefix: 'page.issue_',
        columns: [
          { suffix: '_title', field: 'title', unit: 'text', label: 'A problem on this page' },
          { suffix: '_severity', field: 'severity', unit: 'text', label: 'How serious' },
        ],
      },
    ],
  },

  /** Speed by page. `lcp`/`inp` are milliseconds and `cls` is a unitless ratio,
   *  so it rides as a plain count rather than being dressed as a percent. */
  cvl_page_speed: {
    scalars: [{ id: 'speed.statistic', field: 'statistic', unit: 'text', label: 'Which figure this is' }],
    lists: [
      {
        source: 'pages',
        prefix: 'speed.',
        columns: [
          { suffix: '_path', field: 'path', unit: 'text', label: 'The page' },
          { suffix: '_lcp', field: 'lcp_p75_ms', unit: 'ms', label: 'Largest contentful paint, 75th percentile' },
          { suffix: '_inp', field: 'inp_p75_ms', unit: 'ms', label: 'Interaction to next paint, 75th percentile' },
          { suffix: '_samples', field: 'samples', unit: 'count', label: 'Readings behind it' },
        ],
      },
    ],
  },

  /**
   * WHAT THE WATCHER SAW (§8). `what` is projected as TEXT and quoted whole,
   * for the reason `verdict_line` above is: the sentence carries its own
   * numbers, phrased by a rule out of arithmetic, and a narration recomposing
   * them from parts is a narration doing statistics.
   */
  /**
   * WHAT THE LIVE PAGE IS SHOWING (D2). `last_event_at` is the figure this
   * reading exists for: it is what lets an answer say WHEN something last
   * arrived instead of contradicting the page the person is looking at.
   */
  cvl_live_feed: {
    scalars: [
      { id: 'live.last_event_at', field: 'last_event_at', unit: 'date', label: 'Last event we received' },
      { id: 'live.shown', field: 'shown', unit: 'count', label: 'Recent events read' },
      { id: 'live.total', field: 'total_events', unit: 'count', label: 'Events on file', capped: 'total_events_capped' },
    ],
    lists: [
      {
        source: 'events',
        prefix: 'live.',
        columns: [
          { suffix: '_at', field: 'at', unit: 'date', label: 'When it arrived' },
          { suffix: '_what', field: 'what', unit: 'text', label: 'What happened' },
          { suffix: '_path', field: 'path', unit: 'text', label: 'Where' },
        ],
      },
    ],
  },

  cvl_watch: {
    scalars: [{ id: 'watch.open', field: 'open', unit: 'count', label: 'Things tripping right now' }],
    lists: [
      {
        source: 'trips',
        prefix: 'watch.',
        columns: [
          { suffix: '_what', field: 'what', unit: 'text', label: 'What tripped' },
          { suffix: '_kind', field: 'rule', unit: 'text', label: 'The rule that noticed' },
        ],
      },
    ],
  },
};
