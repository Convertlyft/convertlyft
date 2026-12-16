import { PRICING } from '../../db/src/owner-words';
import {
  anyArr,
  anyObj,
  arr,
  bool,
  dateWindow,
  evidence,
  int,
  limitNote,
  num,
  obj,
  oneOf,
  result,
  str,
  t,
  type ToolOutputSchema,
} from './output-schema-kit';
import { PUBLIC_OUTPUT_SCHEMAS } from './public-output-schemas';
import { HEATMAP_OUTPUT_SCHEMAS } from './heatmap-output-schema';
import { RESEARCH_OUTPUT_SCHEMAS } from './research-output-schemas';
import { ESTIMATES, SEARCH_CONSOLE_AGE, SEO_OUTPUT_SCHEMAS } from './seo-output-schemas';
import { PAGE_TYPE_FIELD, PAGE_TYPE_OUTPUT_SCHEMAS } from './page-type-tool-specs';
import { RECORDING_PATH_OUTPUT_SCHEMAS } from './recording-path-tool-specs';
import { FORM_PURPOSE_OUTPUT_SCHEMAS } from './form-purpose-tool-specs';
import { EVENT_MEANING_OUTPUT_SCHEMAS } from './event-meaning-tool-specs';
import { TODO_LIST_PROPERTIES, TODO_OUTPUT_SCHEMAS } from './todo-tool-specs';
import { SEO_DRAFT_OUTPUT_SCHEMAS } from './seo-draft-tool-specs';
import { SEO_OVERVIEW_OUTPUT_SCHEMAS } from './seo-overview-tool-specs';
import { SEO_SEARCH_CONSOLE_OUTPUT_SCHEMAS } from './seo-search-console-tool-specs';
import { SEO_SERVER_LOGS_OUTPUT_SCHEMAS } from './seo-server-logs-tool-specs';
import { SHOP_JOURNEY_OUTPUT_SCHEMAS } from './shop-journey-tool-specs';
import { SITE_CONTEXT_OUTPUT_SCHEMAS } from './site-context-tool-specs';
import { FUNNEL_STOPPED_OUTPUT_SCHEMAS } from './funnel-stopped-tool-specs';
import { CLICK_MAP_OUTPUT_SCHEMAS } from './click-map-tool-specs';
import { WORKBENCH_OUTPUT_SCHEMAS } from './workbench-tool-specs';

export type { ToolOutputSchema } from './output-schema-kit';

/**
 * Agent Surface S1 (D9, P10) — what each catalogue tool returns, read off the
 * code that builds it (`apps/mcp-server/lib/tools/*`, and the room reads in
 * `apps/web/seo-room-*.mjs` and `seo-sql.mjs` that the SEO tools pass
 * through). Keyed by tool name, beside the specs, because a door may not
 * invent a tool's contract (`registry.ts`).
 *
 * WHICH NAMES ARE HERE. Every catalogue tool the production door publishes
 * through the bridge. A catalogue name the archived registry also carries
 * (`cvl_kpi`, `cvl_whoami`, …) answers with the ARCHIVED payload on that door,
 * so its schema lives with the archived registry. The catalogue's own versions
 * of those names are served only by `apps/mcp-server`'s door, which publishes
 * no `outputSchema` yet.
 *
 * DEPTH. Top-level keys are described fully. A nested row is described where
 * the tool builds it; a blob the tool passes through from a stored reading is
 * typed (`object`, `array`) without inventing its inner fields.
 */

const ok = { ...bool, description: 'True when the write was recorded.' };

/** A row the transport's hints use: the next call, ready to make. */
const nextCall = obj({ tool: str, args_prefilled: anyObj, why: str }, ['tool', 'args_prefilled', 'why']);

/** A crawl-API job (`crawl.ts` jobView). */
const crawlJob = {
  crawl_id: str,
  run_id: { ...str, description: 'The crawl run id: the run_id the site readings name.' },
  url: str,
  status: str,
  pages_crawled: { ...t('integer', 'null'), description: 'Pages fetched, never more than limit.' },
  pages_over_limit: { ...int, description: 'Rows the crawler stored past limit: not listed, not charged.' },
  credits_used: { ...t('integer', 'null'), description: 'Always null: pages_crawled is what counts toward the plan’s “' + PRICING.pagesScanned + '”.' },
  limit: t('integer', 'null'),
  depth: t('integer', 'null'),
  mode: str,
  render: str,
  started_at: str,
  finished_at: t('string', 'null'),
  queued_seconds: { ...num, description: 'Seconds the crawl waited for a crawler slot before it started; present once the crawler has reported it.' },
  reason: str,
  webhook: obj({ url: str, sent_at: t('string', 'null'), last_status: t('integer', 'null') }),
};
const crawlJobRequired = ['crawl_id', 'run_id', 'url', 'status', 'pages_crawled', 'credits_used', 'limit', 'depth', 'mode', 'render', 'started_at', 'finished_at'];

/** `limit` / `cursor` paging (backlog 7): more rows follow when truncated. */
const paged = {
  truncated: { ...bool, description: 'More rows follow this page.' },
  next_cursor: { ...t('string', 'null'), description: 'Pass as cursor for the next rows; null on the last page.' },
};

const frictionTarget = (count: 'clicks' | 'bursts') => {
  // A dead target also counts its dead swipes apart from its clicks (#1230): the two need different fixes.
  const extra: Record<string, typeof int> = count === 'clicks' ? { swipes: int } : {};
  return obj({ path: t('string', 'null'), label: t('string', 'null'), element: t('string', 'null'), people: int, [count]: int, ...extra }, ['path', 'label', 'element', 'people', count, ...Object.keys(extra)]);
};

/** What an SEO room write hands back — the result plus what an Undo needs. */
/** CVL-446 #7b: a free write's preview (dry_run: true): nothing changed; the plan allowance it would use. */
const FREE_WRITE_PREVIEW = {
  dry_run: bool, tool: str, note: str,
  allowance: { ...t('object', 'null'), description: 'The plan allowance this would use: kind, name, uses, used, limit, building, left, left_after, fits. Null when nothing gates it.' },
  would_refuse: { ...t('object', 'null'), description: 'Why the real call would be refused ({code, reason}), or null.' },
};
const seoWrite = (extra: Record<string, Record<string, unknown>>, optional: Record<string, Record<string, unknown>> = {}) =>
  result({ ok, ...extra, ...optional }, ['ok', ...Object.keys(extra)]);


/** cvl_seo_issue_not_a_problem / _on_purpose: the before and after, previewed or applied. */
const issueMarkOut = result(
  {
    issue: str, before: bool, after: bool, dry_run: bool, applied: bool, next: t('array'), undo: t('object', 'null'),
    page: { ...t('string', 'null'), description: 'The one page marked; null for the whole site.' },
    ok: { ...bool, description: 'Deprecated, removed after 2026-11-20: use applied.' },
    issueId: { ...str, description: 'Deprecated, removed after 2026-11-20: use issue.' },
    onPurpose: { ...bool, description: 'Deprecated, removed after 2026-11-20: use after.' },
  },
  ['issue', 'before', 'after', 'dry_run', 'applied'],
);

/** The SEO room reads end with how fresh the search data is (`freshness`). */
const fresh = { refreshedAt: t('string', 'null'), waitingForCap: bool };

/** One `cvl_issues_list` row — the same shape in `issues` and `not_yours_to_fix`. */
const issueRow = arr(
  obj(
    {
      fingerprint: str, title: str, culprit: t('string', 'null'), level: t('string', 'null'), kind: str, owner: str,
      owner_source: t('string', 'null'), owner_evidence: oneOf('modelled'), owner_note: str, status: str,
      dormant: { ...bool, description: 'Open, and not seen for dormant_after_days.' },
      first_seen: str, last_seen: str, event_count: int, resolved: bool,
      people: { ...int, description: 'How many people (distinct visitors) hit it, all time like event_count; internal traffic left out (measured).' },
      visits: { ...int, description: 'How many visits it happened in, all time; internal traffic left out (measured).' },
      buying_page_visits: { ...int, description: 'Of those visits, how many it hit a page where people buy or get in touch (product, cart, checkout, contact, booking, sign-up).' },
      lane: { ...str, description: 'yours_to_fix, tell_app_maker or cant_see: who acts on it.' },
      how_sure: { ...t('string', 'null'), description: 'How sure we are where it came from: exact_spot, which_app or cant_see.' },
    },
    ['fingerprint', 'title', 'kind', 'owner', 'owner_source', 'status', 'dormant', 'first_seen', 'last_seen', 'event_count', 'resolved', 'people', 'visits', 'buying_page_visits', 'lane', 'how_sure'],
  ),
);

export const CATALOGUE_OUTPUT_SCHEMAS: Readonly<Record<string, ToolOutputSchema>> = {
  cvl_sessions_summary: result(
    {
      evidence: evidence('measured'),
      window: { ...t('string', 'object'), description: 'The string "all time", or the {from, to, time_zone} window asked for.' },
      sessions: int,
      converted: int,
      crashed: int,
      crash_free_rate: t('number', 'null'),
      engaged_ms_median: t('number', 'null'),
      by_channel: arr(obj({ channel: str, sessions: int, converted: int, source: str }, ['channel', 'sessions', 'converted'])),
      sources: {
        ...arr(obj(
          {
            source: str, label: str, visits: int, conversions: int, rate: t('number', 'null'),
            likely_bots: { ...int, description: 'The direct row only: visits of the same window that came in direct and looked like bots (automation signals in the browser). Left out of visits, results and every rate; said here so the direct row is not read as all people.' },
          },
          ['source', 'label', 'visits', 'conversions', 'rate'],
        )),
        description: 'Traffic › Sources: all nine sources, most visits first; their visits add up to the visits counted. The direct row also says likely_bots, the visits that looked like bots and were left out.',
      },
      not_a_visit_sessions: { ...t('integer', 'null'), description: 'Recorded stretches of background events only (an error, a vital): not visits, and never counted as visits. Null when it could not be counted in time on a site this busy (left_out_note says so); never zero.' },
      left_out_note: { ...str, description: 'Present only when not_a_visit_sessions is null: why, in words to show a person.' },
      purchase_stage_mapped: t('boolean', 'null'),
      limit: limitNote,
      conversion_limit: str,
    },
    ['evidence', 'window', 'sessions', 'converted', 'crashed', 'crash_free_rate', 'engaged_ms_median', 'by_channel', 'sources', 'purchase_stage_mapped'],
  ),
  cvl_attribution: result(
    {
      evidence: evidence('measured'),
      window: dateWindow,
      lookback_days: int,
      goal: str,
      first_purchase_only: bool,
      group_by: str,
      conversions: { ...int, description: 'Sales, enquiries or sign-ups in the window, deduped by order id: the denominator every model’s shares sum to.' },
      denominator: str,
      // CVL-959 (3), owner "labels ok".
      no_tracked_visit: { ...int, description: 'Results whose person had no visit we counted in the lookback: counted, given to no channel. Can be lower than cvl_kpi’s ‘with no visit’ count, which asks only whether the result itself came during a visit.' },
      // CVL-1016: the part of no_tracked_visit whose person did visit, on visits set aside as likely bots.
      set_aside_likely_bot: { ...int, description: 'Of no_tracked_visit, the results whose person did visit in the lookback, but only on visits set aside as likely bots (a robot-like browser): counted, given to no channel.' },
      multi_visit_buyers: int,
      avg_visits_to_convert: t('number', 'null'),
      avg_days_to_convert: t('number', 'null'),
      not_a_visit_sessions: int,
      models: arr(obj({
        model: str,
        rows: arr(obj(
          { channel: str, platform: t('string', 'null'), conversions: num, revenue: anyObj, first_touch: int, last_touch: int, assisted: int, label: str },
          ['channel', 'platform', 'conversions', 'revenue', 'first_touch', 'last_touch', 'assisted'],
        )),
      }, ['model', 'rows'])),
      limit: limitNote,
    },
    ['evidence', 'window', 'lookback_days', 'goal', 'conversions', 'no_tracked_visit', 'models'],
  ),
  cvl_conversion_paths: result(
    {
      evidence: evidence('measured'),
      window: dateWindow,
      lookback_days: int,
      goal: str,
      first_purchase_only: bool,
      group_by: oneOf('platform', 'channel', 'source'),
      conversions: int,
      denominator: str,
      no_tracked_visit: int,
      set_aside_likely_bot: { ...int, description: 'Of no_tracked_visit, the buyers whose visits in the lookback were all set aside as likely bots.' },
      not_a_visit_sessions: int,
      paths: arr(obj(
        {
          steps: arr(obj({
            channel: { ...str, description: 'Where the visit came from. With group source, one of the nine sources of Traffic › Sources (platform is then null).' },
            platform: t('string', 'null'), count: int,
          }, ['channel', 'platform', 'count'])),
          buyers: int, revenue: anyObj, share: num, cut: bool, session_ids: arr(str),
        },
        ['steps', 'buyers', 'revenue', 'share', 'session_ids'],
      )),
      length_histogram: anyObj,
      time_histogram: anyObj,
      limit: limitNote,
    },
    ['evidence', 'window', 'conversions', 'no_tracked_visit', 'paths', 'length_histogram', 'time_histogram'],
  ),
  cvl_issues_list: result(
    {
      evidence: evidence('measured'),
      window: { ...t('string', 'object'), description: 'The string "all time", or the {from, to, time_zone} window asked for.' },
      count: int,
      ...paged,
      dormant_after_days: int,
      set_aside: int,
      set_aside_note: str,
      impact_note: str,
      owners_note: str,
      issues: issueRow,
      // Q6-A (backlog 56): platform- and app-owned errors, after the site's own.
      not_yours_to_fix: { ...issueRow, description: 'Errors the platform or an installed app owns: they still break the site, but the fix is not in the owner’s code.' },
      not_yours_note: str,
    },
    ['evidence', 'window', 'count', 'truncated', 'next_cursor', 'dormant_after_days', 'set_aside', 'owners_note', 'issues', 'not_yours_to_fix', 'not_yours_note'],
  ),
  cvl_replays_list: result(
    { evidence: evidence('indexed'), count: int, replays: arr(anyObj), note: str },
    ['evidence', 'count', 'replays', 'note'],
  ),
  cvl_connections_list: result(
    {
      evidence: evidence('indexed'),
      environment: str,
      connections: arr(
        obj(
          { provider: str, service: t('string', 'null'), status: str, state: str, connected_at: t('string', 'null'), last_ok_at: t('string', 'null') },
          ['provider', 'status', 'state'],
        ),
      ),
    },
    ['evidence', 'environment', 'connections'],
  ),

  // The six stored SEO readings: one `json_build_object` each (`seo-sql.mjs`),
  // so the top-level keys are fixed; three add a page of room rows.
  cvl_seo_backlinks: result(
    {
      evidence: evidence('indexed'), snapshots: anyArr, linkGapPull: t('object', 'null'), linkGaps: anyArr,
      siteUrl: t('string', 'null'),
      rankTracked: { ...bool, description: 'A rank-tracking market is set up for this site. It does not mean any search is tracked yet: cvl_seo_rank says nothing_tracked when none is.' },
      rivals: anyArr,
      // CVL-399 item 12: with no snapshot, why snapshots is empty and the read that has the counts now.
      snapshots_note: { ...str, description: 'Present only when snapshots is empty: no snapshot was ever pulled (missing data, not zero links), and how to get the counts.' },
      // CVL-621 #3: the link gap as the SEO room shows it.
      linkGapRivals: { ...arr(str), description: 'The rivals in use that linkGaps is compared against (the SEO room’s, in its market). Empty: no rival in use yet, so no row is shown.' },
      linkGapsHidden: obj(
        { spam: int, unvouched: int, notToRivalsUsedNow: int },
        ['spam', 'unvouched', 'notToRivalsUsedNow'],
      ),
      linkGaps_note: { ...str, description: 'How the rows were picked and how many were hidden, in words.' },
      rivals_note: { ...str, description: 'Present when the last link-gap check compared other rivals than the ones in use now.' },
      next: arr(nextCall),
    },
    ['evidence', 'snapshots', 'linkGapPull', 'linkGaps', 'siteUrl', 'rankTracked', 'rivals'],
  ),
  cvl_seo_ai: result(
    {
      evidence: evidence('indexed'), latestPull: t('object', 'null'), mentions: anyArr, byPlatform: anyArr, history: anyArr,
      siteUrl: t('string', 'null'), market: t('object', 'null'),
      // CVL-446 #16c, appended: this month's failed automatic reads, and what they mean for the next one.
      failedReads: anyArr, cooldown: t('object', 'null'),
    },
    ['evidence', 'latestPull', 'mentions', 'byPlatform', 'history', 'siteUrl', 'market', 'failedReads', 'cooldown'],
  ),

  // One Ask turn (`ask-ledger.ts` answerWith): the recorded turn, then the
  // turn's own metadata spread over it, which varies with the route it took.
  cvl_ask: result(
    {
      evidence: evidence('modelled'), conversation_id: str, turn_id: str, status: str, answer: t('string', 'null'),
      parts: anyArr, steps: anyArr, related: anyArr, share_token: t('string', 'null'), citations: anyArr,
      refusal: t('string', 'object', 'null'), ask: t('object', 'null'), coverage: str,
      // CVL-446 #7b: null under Pricing v2 (no dollar reaches the owner's Ask).
      spend: { ...obj({ ask: num, operator: num, cap: num, is_platform_default: bool }, ['ask', 'operator', 'cap', 'is_platform_default']), type: ['object', 'null'] },
      mode: str, mode_line: str, tools_used: arr(str), skills: arr(str), proposals: anyArr, applied: anyArr,
      cost_usd: t('number', 'null'), first_token_ms: t('integer', 'null'), could_not_read: arr(str), cannot_measure: arr(str),
    },
    ['evidence', 'conversation_id', 'turn_id', 'status', 'answer', 'parts', 'steps', 'related', 'share_token', 'citations', 'refusal', 'ask', 'coverage', 'spend'],
  ),

  cvl_dead_clicks: result(
    { evidence: evidence('measured'), window: dateWindow, targets_found: int, total_people: int, targets: arr(frictionTarget('clicks')), ...paged, note: limitNote },
    ['evidence', 'window', 'targets_found', 'total_people', 'targets', 'truncated', 'next_cursor'],
  ),
  cvl_rage_clicks: result(
    { evidence: evidence('measured'), window: dateWindow, targets_found: int, total_people: int, targets: arr(frictionTarget('bursts')), ...paged, note: limitNote },
    ['evidence', 'window', 'targets_found', 'total_people', 'targets', 'truncated', 'next_cursor'],
  ),
  cvl_form_friction: result(
    {
      evidence: evidence('measured'), window: dateWindow, forms_found: int,
      forms: arr(obj(
        {
          form: t('string', 'null'), path: t('string', 'null'), starts: int, submits: int, submits_then_error: int, abandoned: int,
          completion_rate: { ...t('number', 'null'), description: 'A fraction, 0..1. Null under the minimum sample or over zero starts.' },
        },
        ['form', 'path', 'starts', 'submits', 'submits_then_error', 'abandoned', 'completion_rate'],
      )),
      rates: str,
      note: limitNote,
    },
    ['evidence', 'window', 'forms_found', 'forms', 'rates'],
  ),
  cvl_page_attention: result(
    {
      evidence: evidence('measured'), window: dateWindow, pages_found: int,
      pages: arr(obj(
        { path: t('string', 'null'), views: int, scroll_depth_median: t('number', 'null'), scroll_samples: int, engaged_ms_median: t('number', 'null'), engaged_samples: int },
        ['path', 'views', 'scroll_depth_median', 'scroll_samples', 'engaged_ms_median', 'engaged_samples'],
      )),
      ...paged,
      medians: str,
      note: limitNote,
    },
    ['evidence', 'window', 'pages_found', 'pages', 'truncated', 'next_cursor', 'medians'],
  ),
  cvl_watch: result(
    {
      evidence: evidence('measured'), open: int,
      trips: arr(obj({ kind: str, rule: t('string', 'null'), what: t('string', 'null'), since: str }, ['kind', 'rule', 'what', 'since'])),
      limit: limitNote,
      // CVL-388 S9: cvl_watch is cvl_todos_list with area urgent too.
      ...TODO_LIST_PROPERTIES,
    },
    ['evidence', 'open', 'trips', 'tab', 'area', 'todos', 'counts', 'checks_delayed', 'delayed_sources'],
  ),
  cvl_live_feed: result(
    {
      evidence: evidence('measured'), shown: int, total_events: int,
      // [removed when published: a note that named a real site or a private business detail]
      total_events_capped: bool, counts: str, last_event_at: t('string', 'null'),
      events: arr(obj(
        { at: str, key: str, path: t('string', 'null'), device: t('string', 'null'), country: t('string', 'null'), what: str },
        ['at', 'key', 'path', 'device', 'country', 'what'],
      )),
      limit: limitNote,
    },
    ['evidence', 'shown', 'total_events', 'total_events_capped', 'last_event_at', 'events'],
  ),
  cvl_page_conversions: result(
    {
      evidence: evidence('measured'), window: dateWindow, attribution: str,
      counts: obj({ purchase_sessions: str, goal_sessions: str }, ['purchase_sessions', 'goal_sessions']),
      purchase_stage_mapped: bool, pages: anyArr, rates: str, limit: limitNote,
      type: { ...str, description: 'The page type the rows were narrowed to, when type was given.' },
      // CVL-388 S15a: with source, one source's landing pages (no counts or purchase_stage_mapped then).
      source: str, label: str, source_visits: int, source_conversions: int, source_rate: t('number', 'null'),
    },
    ['evidence', 'window', 'attribution', 'pages'],
  ),
  cvl_page_speed: result(
    {
      evidence: evidence('measured'), window: dateWindow, statistic: str, pages_read: int,
      pages: arr(obj(
        { path: str, samples: int, lcp_p75_ms: int, inp_p75_ms: t('integer', 'null'), cls_p75: t('number', 'null') },
        ['path', 'samples', 'lcp_p75_ms', 'inp_p75_ms', 'cls_p75'],
      )),
      note: limitNote,
    },
    ['evidence', 'window', 'statistic', 'pages_read', 'pages'],
  ),

  cvl_run_crawl: result(
    {
      evidence: evidence('measured'), run_id: str, url: str, max_pages: int, status: oneOf('running'), note: str,
      applied: obj({ surface: str, url: str, summary: str }, ['surface', 'url', 'summary']),
    },
    ['evidence', 'run_id', 'url', 'max_pages', 'status', 'note', 'applied'],
  ),
  cvl_error_brief: result(
    {
      evidence: evidence('measured'), ref: str, fingerprint: str, kind: str, owner: str,
      owner_source: t('string', 'null'), owner_evidence: oneOf('modelled'), owner_note: str,
      status: str, window: str, set_aside: bool, action: str, note: str, brief: anyObj,
      renderings: obj({ ai_short: str, ai_full: str, ticket: str, app_maker: str }, ['ai_short', 'ai_full', 'ticket', 'app_maker']),
      lane: { ...str, description: 'yours_to_fix, tell_app_maker, cant_see or not_a_problem.' },
      how_sure: { ...t('string', 'null'), description: 'exact_spot, file_only, which_app or cant_see: how sure we are where it came from. file_only: the site’s own stack with no source map, so the file but not the exact line.' },
      sentences: { ...arr(obj({ sentence: str, sentence_source: oneOf('from_error', 'best_guess') }, ['sentence', 'sentence_source'])),
        description: 'Each sentence the hand-off states, and where it comes from: from_error (captured and counted) or best_guess (an estimate).' },
    },
    ['evidence', 'ref', 'fingerprint', 'kind', 'owner', 'owner_source', 'status', 'window', 'set_aside', 'action', 'brief', 'renderings'],
  ),
  cvl_error_fix_shipped: result(
    { evidence: evidence('indexed'), ref: str, fingerprint: str, fix_marked_at: str, clock: oneOf('started', 'already_running'), note: str },
    ['evidence', 'ref', 'fingerprint', 'fix_marked_at', 'clock', 'note'],
  ),

  cvl_crawl_start: result(
    {
      evidence: evidence('indexed'), ...crawlJob,
      // #98: the MCP answer names where the secret is; only the REST start carries it.
      webhook_secret: str, webhook_secret_url: str, webhook_note: str,
      max_credits: { ...t('integer', 'null'), description: 'Always null: the crawl uses at most limit of the plan’s “' + PRICING.pagesScanned + '”.' },
      pages_left_this_month: { ...t('integer', 'null'), description: 'Crawl pages left free on the plan this month before this crawl; null = no allowance on file.' },
      balance: { ...t('integer', 'null'), description: 'Always null (“' + PRICING.pagesScanned + '” takes its place).' },
      balance_after_max: { ...t('integer', 'null'), description: 'Always null.' },
      pages_today: { ...int, description: 'Pages this workspace’s crawl-API crawls fetched today (UTC).' },
      next: arr(nextCall),
    },
    ['evidence', ...crawlJobRequired, 'next'],
  ),
  cvl_crawl_status: result(
    {
      evidence: evidence('indexed'),
      // Without crawl_id: the recent crawls, whether one is running (any door), and the limits (D8).
      crawls: arr(obj(crawlJob, crawlJobRequired)),
      crawl_running: bool,
      limits: obj({ running: int, pages_per_crawl: int }, ['running', 'pages_per_crawl']),
      site_crawl: { ...t('object', 'null'), description: 'The SEO tab’s newest crawl of this site, by run_id; read it with cvl_site_pages.' },
      today: obj({ crawls_started: int, pages_crawled: int, credits_charged: t('integer', 'null') }, ['crawls_started', 'pages_crawled', 'credits_charged']),
      rows_over_limit: int,
      // With crawl_id: that one crawl and a page of its rows.
      ...crawlJob,
      total: int, offset: int, pages: anyArr, note: str, next_offset: int,
      robots: { ...t('object', 'null'), description: 'The robots.txt result the crawler recorded for this run (status, outcome, start URL allowed, sitemaps, crawl-delay); null when it was not read.' },
      failure_reason: { ...t('string', 'null'), description: 'Why the crawl stopped, in the crawler’s word (timed-out, site-unreachable, robots-blocked, bot-wall, no-progress, queue-full …); null when it finished normally or did not say.' },
    },
    ['evidence'],
  ),
  cvl_crawl_page: result(
    {
      evidence: evidence('indexed'), crawl_id: str, url: str, status: t('integer', 'null'), title: t('string', 'null'),
      description: t('string', 'null'), h1: t('string', 'null'), lang: t('string', 'null'), canonical: t('string', 'null'),
      headings: anyArr, markdown: t('string', 'null'), markdown_truncated: bool, words: t('integer', 'null'), links: anyArr,
      limit: limitNote,
      screenshot: { ...obj({ mime_type: str, attached: str }), description: 'When asked for: the picture travels as an image content block beside this result.' },
    },
    ['evidence', 'crawl_id', 'url', 'status', 'title', 'description', 'h1', 'lang', 'canonical', 'headings', 'markdown', 'markdown_truncated', 'words', 'links'],
  ),

  // The SEO room reads (`seo-room-reads.mjs`, `seo-room-dashboard.mjs`).
  cvl_seo_flow: result(
    {
      evidence: evidence('indexed'), crawlId: t('string', 'null'), runStatus: t('string', 'null'),
      run_id: { ...t('string', 'null'), description: 'The crawl run the chain worked from: the run_id the site readings name.' },
      steps: arr(obj({ step: str, status: str, reason: t('string', 'null'), counts: anyObj, finishedAt: t('string', 'null'),
        // CVL-446 #23: the search_console step only: why its data is behind, or null.
        behind: { ...t('string', 'null'), description: 'search_console only: why the keyword list’s Search Console data is more than 3 days old, from the search capture that feeds it (newer days not merged yet, its last run failed, or Google publishes late); null otherwise.' } }, ['step', 'status', 'reason', 'finishedAt'])),
      ...fresh,
      search_console_age: SEARCH_CONSOLE_AGE,
    },
    ['evidence', 'crawlId', 'run_id', 'runStatus', 'steps', 'refreshedAt', 'waitingForCap'],
  ),
  // Unknown search: just the keyword and the reason. Known: the full detail.
  cvl_seo_keyword: result(
    {
      evidence: evidence('indexed'), keyword: t('string', 'null'), reason: str, market: int, tiles: anyObj, tracked: bool,
      mappedPage: t('string', 'null'), positionSeries90d: anyArr, rivalSeries90d: anyArr, volumeByMonth: anyArr, top10: anyArr,
      top10Date: t('string', 'null'),
      top10Source: { ...t('string', 'null'), description: 'rank_check: this search’s newest rank check; research: the results page this site bought with cvl_seo_serp, used until a rank check exists; null: neither.' },
      relatedPreview: anyArr, questionsPreview: anyArr, ...fresh,
      // CVL-446 #14: the mapped page's Search Console figures, with the page and the days (the page's totals, not this search's).
      mappedPageGsc: { ...t('object', 'null'), description: 'The mapped page’s Search Console clicks and impressions over the Overview’s 28 captured days (web): {page, from, to, clicks, impressions}. The page’s totals across every search, not this search’s.' },
      on_file: { ...bool, description: 'False when this search is not in the site’s keyword list, so nothing is stored for it.' },
      suggested_next: anyObj,
      estimates: ESTIMATES,
    },
    ['evidence', 'keyword'],
  ),
  cvl_seo_opportunities: result(
    {
      evidence: evidence('indexed'), market: int, counts: anyObj, rows: anyArr,
      next: { ...t('string', 'null', 'array'), description: 'Older name for next_cursor. The door puts its next-step hints here instead (the skill to read first); read next_cursor.' },
      next_cursor: { ...t('string', 'null'), description: 'Pass as cursor for the next page; null on the last page.' },
      truncated: bool,
      ...fresh,
      estimates: ESTIMATES,
    },
    ['evidence', 'market', 'counts', 'rows', 'next_cursor', 'truncated', 'refreshedAt', 'waitingForCap', 'estimates'],
  ),
  // A stored brief's own {crawled, blocked} tally rides under `brief_evidence`,
  // so `evidence` stays the class every tool carries.
  cvl_seo_brief: result(
    {
      evidence: evidence('indexed'),
      brief_evidence: { ...obj({ crawled: int, blocked: int, pending: int, lowConfidence: bool }, ['crawled', 'blocked']), description: 'For a stored brief: how many of the top pages it studied were read (crawled), how many could not be (blocked), and how many are still being read (pending: never counted as blocked). lowConfidence: built from 2 pages, not 3 or more.' },
      state: { ...t('string', 'null'), description: 'complete (ready to use) · needs_facts (written, but with [Fill in: …] gaps only the owner can fill; factsNeeded says how many) · preparing · thin (too few ranking pages could be read; not a plan) · retry (ours failed; make it again). Lists offer only complete ones.' },
      factsNeeded: { ...t('integer', 'null'), description: 'How many [Fill in: …] gaps the written brief has: a price, figure, time, name or claim the site\'s own pages never state. 0 when none; the state is needs_facts while any remain.' },
      briefId: str, keyword: t('string', 'null'), market: int, status: str, reason: t('string', 'null'), page: t('string', 'null'),
      topUrls: anyArr, facts: t('object', 'array', 'null'), checklist: t('array', 'null'), groups: t('object', 'array', 'null'),
      decisions: t('object', 'array', 'null'), suggestions: t('object', 'array', 'null'), suggestionsStatus: t('string', 'null'),
      suggestionsFailure: { ...t('object', 'null'), description: 'Only when the suggestions failed: {kind, reason, at, retriesLeft}. kind: off_target · no_model_key · model_timeout · model_error · no_plan · writer_error; reason: one fixed sentence for the kind (never the error itself); retriesLeft: automatic retries left (0: press Try again on the brief; an off-target brief is never retried).' },
      generatedAt: t('string', 'null'),
      why: { ...t('object', 'null'), description: 'For a brief on your page: Google views and clicks (28 days; null when Search Console is not connected) and rate {results, visits, estimated} — how often visits to the page became results (our tag, 56 days; the site\'s rate, estimated: true, under 30 visits). site_type names the result. Null for a new page.' },
      searches: { ...anyArr, description: 'The page\'s top 5 non-brand searches (Search Console, latest 28 days): {query, impressions, clicks, position, keep}. keep: already in the top 3 — keep its words in the title and main heading.' },
      benchmark: { ...t('object', 'null'), description: 'What the top pages read do: pages, words {median, min, max, of, estimated: true — the count includes menus and footers}, searchInTitle, answerQuestions (pages of `pages`), schema [{type, pages}]. Null when none could be read.' },
      // CVL-482 2.1 (owner Q5, Q6, Q12).
      after: { ...t('object', 'null'), description: 'After the brief\'s page is published: published {url, at, via (manual | crawl), confirmedAt} or null; checks [{check, passed, observed, checkedAt}] — what the latest crawl of the page saw for each checklist item; worked — null until Confirmed live, then {state: measuring (daysLeft) | no_search_console | no_before (Search Console does not cover the whole 28 days before; never a verdict without them) | worked | worse | no_change, from, to (the 28 days after, in Search Console\'s Pacific days: from is the day after the confirmation day, which counts on neither side), signals [{key: views | position | clicks, before, after, usable, dir, short}], waitingFor}: views count with 100+ in either 28-day window, position with 20+ views a side, clicks with 10+ in both; views and clicks move (dir up or down) only by 20%+ of the 28 days before, position by 3+ places, else dir is flat; the result goes by priority: views decide, then position when views are flat or too few, then clicks — the first usable signal that moved is worse (down) or worked (up), no_change names the first signal short of data in waitingFor, or waitingFor null when every signal has enough data and none moved (about the same); before and after, never a cause; track — null when the search is tracked, else {search, used, limit, atLimit, weakest [{keyword, lastSeen, why}]}: the offer to track it (cvl_seo_track_keywords) and, at the limit, the tracked searches seen longest ago in the top 100 to swap out (swapOut).' },
      // CVL-482 3.4 (owner Q10).
      stage: { ...t('string', 'null'), description: 'Where the brief stands on the Content briefs list: to_review (ready, no draft) · writing (being made, or its draft is still a draft) · ready_to_publish (its draft is ready) · live (published; Google is being measured) · worked · got_worse · no_clear_change (the verdict in after.worked); null for a brief that did not finish (an idea); absent with no brief.' },
      // CVL-482 1.11 (owner Q8, Q17).
      usualMinutes: { ...t('integer', 'null'), description: 'Only while the brief is being made (queued, its top pages being read, or its suggestions being written): how long this site\'s own briefs usually take from queued to ready, in whole minutes rounded up (the middle of its last runs, up to 20 in 90 days), or null until the site has 3 such runs. Absent on a ready or stopped brief.' },
      read_seconds: { ...t('number', 'null'), description: 'How long the crawler took to read the ranking pages for this build, not counting any wait for a crawler slot (s). Null until the read has finished, or when nothing was crawled.' },
      queued_seconds: { ...t('number', 'null'), description: 'How long this build\'s read waited for a crawler slot before it started (s). Null while it is still waiting, or when the crawler did not report it.' },
    },
    ['evidence', 'keyword', 'status'],
  ),
  cvl_seo_agency_matrix: result(
    { evidence: evidence('indexed'), market: int, sites: arr(str), competitors: anyArr },
    ['evidence', 'sites', 'competitors'],
  ),

  // The free SEO writes (`seo-room-actions.mjs`): no evidence class, because
  // they report what was written, not a reading.
  // CVL-446 #7b: dry_run: true answers the preview keys instead.
  cvl_seo_track_keywords: seoWrite({ tracked: int }, FREE_WRITE_PREVIEW),
  cvl_seo_untrack_keywords: seoWrite({ tracked: int }),
  cvl_seo_set_competitor_state: seoWrite({ previous: str, dismissUntil: t('string', 'null') }, FREE_WRITE_PREVIEW),
  cvl_seo_brief_keywords: seoWrite({ decided: int }),
  // CVL-388: a preview unless dry_run:false (next = the call that applies it; undo once applied).
  cvl_seo_issue_not_a_problem: issueMarkOut,
  cvl_seo_opportunity_track: seoWrite({ trackedId: str }),
  cvl_seo_set_keyword_money: seoWrite({ previous: t('boolean', 'null') }),
  cvl_seo_map_keyword_page: seoWrite({ previous: t('string', 'null') }),
  cvl_seo_add_keywords: seoWrite({ added: int }),
  // App touch-ups #8: ok is false on a dry run (status 'quote'), true once the market is added.
  cvl_seo_add_market: result(
    {
      ok, status: str, market: obj({ locationCode: int, languageCode: str, device: str }, ['locationCode', 'languageCode', 'device']),
      keywords: int, keywordsOverCap: int, schedule: str, creditsPerCheck: t('integer', 'null'), creditsPerMonth: t('integer', 'null'), firstCheckAt: t('string', 'null'), overLimit: bool, reason: str,
    },
    ['ok', 'status', 'market', 'keywords', 'schedule', 'creditsPerCheck', 'creditsPerMonth', 'firstCheckAt', 'overLimit'],
  ),
  // D26 (S11): the two paid steps run under seo:write — the chain run they started, or the brief.
  cvl_seo_run_flow: result({ runId: str }, ['runId']),
  cvl_seo_make_brief: result({
    briefId: t('string', 'null'), status: str,
    // CVL-482 1.1: the search the brief is for (the page's title when only page_url was given).
    keyword: str,
    // CVL-446 #9: where the brief stands and when to look again (stageOf), and the read that opens it.
    stage: str, poll_after_s: t('integer', 'null'), est_ready_s: t('integer', 'null'), next: anyArr,
  }, ['briefId', 'status']),
  // CVL-388 S2: the free Check now; `status` is started (the provider has it), and the positions land on cvl_seo_rank.
  cvl_seo_check_now: result({ status: str, keywords: int, pages: int, note: str }, ['status']),
  // CVL-482 2.1: I've published — the brief, its draft, the address, and what #1461's publish closed.
  cvl_seo_brief_published: result({ ok, briefId: str, draftId: str, url: str, changed: bool, closed: obj({ brief: bool, opportunities: int }, ['brief', 'opportunities']) }, ['ok', 'briefId', 'draftId', 'url']),
  // CVL-482 3.4: Not for us, Later and Show again on a content brief idea — the search, and Later's day.
  cvl_seo_opportunity_set: result({ ok, keyword: str, until: { ...t('string', 'null'), description: 'Later: the day (UTC, start of day) the idea comes back; null otherwise.' } }, ['ok', 'keyword']),
  // Q48/Q49: Search Console sitemaps — Google's stages, never "indexed".
  cvl_seo_sitemaps: result(
    {
      evidence: evidence('indexed'), status: str, site: t('string', 'null'), source: str, google: str, message: str,
      write_access: { ...t('boolean', 'null'), description: 'Whether the connection may submit a sitemap; null when it could not be told.' },
      checked_at: t('string', 'null'), suggested: str, sitemaps: anyArr, inspection: t('object', 'null'), recent: anyArr,
    },
    ['evidence', 'status', 'site', 'write_access', 'sitemaps'],
  ),
  cvl_seo_submit_sitemap: result(
    {
      status: str, site: str, feedpath: str, write_access: t('boolean', 'null'), would: str, message: str,
      sitemap: t('object', 'null'), next: t('object', 'null'),
    },
    ['status', 'feedpath'],
  ),
  // Agent Surface S5: the no-account door.
  ...PUBLIC_OUTPUT_SCHEMAS,

  // Agent Surface S8 (`tools/behaviour.ts`): one moment of a visit, and the Funnels and Paths reports.
  cvl_replay_moment: result(
    {
      evidence: evidence('measured'),
      session_id: str,
      moment: obj(
        { at: str, picked_by: oneOf('at', 'first_friction', 'session_start', 'issue', 'rage_burst'), event: t('string', 'null'), session_id: str },
        ['at', 'picked_by', 'event'],
      ),
      window: obj({ from: str, to: str }, ['from', 'to']),
      recording_held: bool,
      timeline: arr(
        obj(
          {
            t_ms: { ...int, description: 'Milliseconds from the moment; negative is before it.' },
            at: str, kind: str, path: t('string', 'null'), label: str, error: str,
            input_length: { ...t('integer', 'null'), description: 'Characters typed, never the text; null for a password.' },
          },
          ['t_ms', 'at', 'kind', 'path'],
        ),
      ),
      truncated: bool,
      frames: { ...anyArr, description: 'Pictures of the moment. Empty: none are drawn on the server yet (frames_note).' },
      frames_pending: bool,
      frames_note: str,
      note: str,
      limit: limitNote,
    },
    ['evidence', 'session_id', 'moment', 'window', 'recording_held', 'timeline', 'truncated', 'frames', 'frames_pending', 'frames_note', 'note'],
  ),
  cvl_funnel_report: result(
    {
      evidence: evidence('measured'), window: dateWindow, device: str,
      funnel: { ...t('object', 'null'), description: 'The saved funnel counted: the one named by funnel_id, or the main funnel when nothing was named (main_funnel true).' },
      counts: str,
      verdict: { ...str, description: 'One line: how many reached the last step, and where most people were lost.' },
      counted_from: { ...str, description: 'Present when the counts come from the days stored once a day (today counted live); medians are then null.' },
      most_lost: { ...t('object', 'null'), description: 'The move that lost the biggest share of its people: from_position, to_position, of, lost.' },
      steps: arr(
        obj(
          {
            position: int, event: t('string', 'null'), stage: str, stage_name: str, path_contains: t('string', 'null'),
            path_match: { ...t('string', 'null'), description: 'How path_contains matches: contains (the address contains it) or section (that page, or any page under it). Null when the step has no page filter.' },
            method: { ...t('string', 'null'), description: 'How the person got in touch (whatsapp, tel, mailto, sms, messenger) when a contact_click step is narrowed to one way; null counts every way.' },
            page_type: { ...t('string', 'null'), description: 'A page-group step: every page sorted as this page type.' },
            or_events: { ...t('array', 'null'), description: 'More events that also count as this step.' },
            people: { ...t('integer', 'null'), description: 'Null when state is not_set_up: the stage cannot count anyone, which is not zero people. On a steps funnel, the same number as visits (kept for older clients).' },
            visits: { ...t('integer', 'null'), description: 'Steps funnels: the visits that did this step at or after the step before it.' },
            state: { ...oneOf('ok', 'not_set_up'), description: 'Stage-model steps only. not_set_up: nothing is mapped to the stage, or it has never once been stamped.' },
            reason: str,
            median_seconds_from_previous: t('number', 'null'),
          },
          ['position', 'event', 'path_contains', 'people', 'median_seconds_from_previous'],
        ),
      ),
      finished_and_converted: { ...t('integer', 'null'), description: 'Null for a stage model, which has no sequence to finish.' },
      medians: str,
      unknown_events: arr(str),
      sent_events: { ...arr(str), description: 'The events this site does send, when a step names one it never sent.' },
      warning: str,
      note: limitNote,
    },
    ['evidence', 'window', 'device', 'funnel', 'counts', 'steps', 'finished_and_converted'],
  ),
  cvl_paths: result(
    {
      evidence: evidence('measured'), window: dateWindow, counts: str, totals: anyObj,
      pages_in_window: { ...int, description: 'Pages the read returned (the busiest 200 at most); totals count every page.' },
      pages: arr(
        obj(
          { path: str, views: int, went_on: int, again: int, left_site: int, started: int, only_page: int, started_converted: int, next: anyArr, prev: anyArr, page_type: PAGE_TYPE_FIELD },
          ['path', 'views', 'went_on', 'again', 'left_site', 'started', 'only_page', 'started_converted', 'next', 'prev', 'page_type'],
        ),
      ),
      note: limitNote,
      type: { ...str, description: 'The page type the rows were narrowed to, when type was given.' },
    },
    ['evidence', 'window', 'counts', 'totals', 'pages_in_window', 'pages'],
  ),
  // Agent Surface S7 (`tools/heatmap.ts`): one page's heatmap, as data and a picture.
  ...HEATMAP_OUTPUT_SCHEMAS,
  // Agent Surface S11 (D17, D31): SEO research on any domain, and usage.
  ...RESEARCH_OUTPUT_SCHEMAS,
  // The SEO and site readings reshaped by the 2026-10-10 MCP/API backlog (paged, compact).
  ...SEO_OUTPUT_SCHEMAS,
  // Page types (epic slice PT18).
  ...PAGE_TYPE_OUTPUT_SCHEMAS,
  // Owner ruling Q51: pages to mask or skip in recordings.
  ...RECORDING_PATH_OUTPUT_SCHEMAS,
  // Page types (epic slice PT25): what each form is for.
  ...FORM_PURPOSE_OUTPUT_SCHEMAS,
  // Page types (epic slice PT26): what the site's own events mean.
  ...EVENT_MEANING_OUTPUT_SCHEMAS,
  // CVL-388 S9: What to do.
  ...TODO_OUTPUT_SCHEMAS,
  ...SEO_DRAFT_OUTPUT_SCHEMAS,
  ...SEO_OVERVIEW_OUTPUT_SCHEMAS,
  ...SEO_SEARCH_CONSOLE_OUTPUT_SCHEMAS,
  ...SHOP_JOURNEY_OUTPUT_SCHEMAS,
  ...SEO_SERVER_LOGS_OUTPUT_SCHEMAS,
  ...SITE_CONTEXT_OUTPUT_SCHEMAS,
  ...FUNNEL_STOPPED_OUTPUT_SCHEMAS,
  ...CLICK_MAP_OUTPUT_SCHEMAS,
  ...WORKBENCH_OUTPUT_SCHEMAS,
};
