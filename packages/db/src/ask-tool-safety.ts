/**
 * ASK'S TOOL SAFETY FIELDS (CVL-648, Ask S4). Every tool the MCP door publishes has an entry here, and Ask calls no
 * tool without one: `safetyOf` answers null for a name it does not know, and the tool check (ask-tool-gate.ts) refuses
 * that call. `apps/mcp-server/tests/ask-tool-safety.test.ts` fails when a catalogue tool has no entry, when an entry
 * names a tool the catalogue does not have, or when an entry disagrees with its tool's spec (class, untrustedContent).
 *
 *   effect     read     the call changes nothing (the spec's class is read).
 *              instant  owner G11: a change to Convertlyft's own labels or lists, with a tested Undo, free, nothing
 *                       leaves Convertlyft, and what is recorded is unchanged. It runs at once unless the conversation
 *                       is untrusted, when it needs a fresh press like every other change.
 *              press    every other change or spend: it never runs without a press, whatever the conversation read.
 *   untrusted  the result fields that carry text a stranger could have written, each with its kind (UNTRUSTED_KINDS).
 *              Keys are matched anywhere in the result. `flaggedRows`: the marks apply only inside a row that carries
 *              `untrusted: true` (a memory kept on an untrusted conversation, 0445): the mark carries forward.
 *   safe       FAIL CLOSED: the keys whose strings are Convertlyft's own (ids we issue, enums, dates, our own sentences),
 *              read off the code that builds the result. Every other non-empty string in a result is marked `unlisted`
 *              until its key is named here or under `untrusted`, so a field nobody listed is a stranger's text, never
 *              trusted by omission. A key under `untrusted` wins over `safe`. ENVELOPE_SAFE holds for every tool.
 *   fetchArgs  arguments holding a URL our crawler will fetch: the site's own domain, or exactly a URL an earlier
 *              search result or tool row of the conversation showed, sent as url.href (ask-tool-gate.ts).
 *   searchArgs arguments sent out of Convertlyft as a search (a search or SEO data vendor). Logged, and refused when a
 *              figure from this workspace's tool rows is inside one (ask-figures.ts).
 *
 * Kinds are the owner's list (CVL-648): page titles, URLs, UTM values, event and form names, error text, search terms,
 * recording text, web and crawler content, screenshots; plus `stored_text`, text a member or Ask kept (a note, a to-do
 * title, a memory) that may carry a stranger's words forward; and `unlisted`, a string under a key the tool's entry
 * names neither way.
 */

export const UNTRUSTED_KINDS = [
  'page_title',
  'url',
  'utm',
  'event_name',
  'form_name',
  'error_text',
  'search_term',
  'recording_text',
  'web_content',
  'screenshot',
  'stored_text',
  'unlisted',
] as const;
export type UntrustedKind = (typeof UNTRUSTED_KINDS)[number];

export type ToolEffect = 'read' | 'instant' | 'press';

/**
 * Safe on every tool: the catalogue's own envelope. `evidence` is its fixed class (measured, indexed, modelled);
 * `receipt_id` is the id the transport writes onto a read's payload (apps/mcp-server/lib/receipt.ts attachReceipt).
 */
export const ENVELOPE_SAFE: readonly string[] = ['evidence', 'receipt_id'];

export interface ToolSafety {
  readonly effect: ToolEffect;
  readonly untrusted: Readonly<Record<string, UntrustedKind>>;
  readonly safe?: readonly string[];
  readonly flaggedRows?: true;
  readonly fetchArgs?: readonly string[];
  readonly searchArgs?: readonly string[];
}

// Field groups, named once so two tools reading the same kind of row mark it the same way.
const PAGE = { url: 'url', path: 'url', title: 'page_title', h1: 'page_title', description: 'page_title' } as const;
const CRAWLED = { ...PAGE, canonical: 'url', lang: 'web_content', text: 'web_content', markdown: 'web_content', detail: 'web_content' } as const;
const ELEMENT = { path: 'url', label: 'recording_text', element: 'recording_text', selector: 'recording_text' } as const;
const ERROR = { title: 'error_text', culprit: 'error_text', message: 'error_text', error: 'error_text', path: 'url', url: 'url' } as const;
const TODO = { title: 'stored_text', claim_note: 'stored_text', note: 'stored_text', subject: 'stored_text', what: 'stored_text', path: 'url', href: 'url' } as const;
const SERP = { url: 'url', domain: 'url', title: 'web_content', description: 'web_content', excerpt: 'web_content', keyword: 'search_term' } as const;
const SEO_ROWS = { keyword: 'search_term', page: 'url', url: 'url', path: 'url', title: 'page_title', mappedPage: 'url' } as const;
const SITE = { name: 'stored_text', site_url: 'url', siteUrl: 'url', site: 'url' } as const;
const NONE = {} as const;
/**
 * CVL-649 S5.3: what production's answers carry besides a stranger's text, now that Ask's door forwards them: the
 * transport's next hints (a tool name, our why), the untrusted_content notice, and an answer's window.
 */
const NEXT_SAFE = ['tool', 'why', 'untrusted_content'] as const;
const WINDOW_SAFE = ['from', 'to', 'handle', 'data_complete_through', 'time_zone'] as const;

const read = (untrusted: Readonly<Record<string, UntrustedKind>> = NONE, more: Partial<ToolSafety> = {}): ToolSafety =>
  ({ effect: 'read', untrusted, ...more });
const instant = (untrusted: Readonly<Record<string, UntrustedKind>> = NONE, more: Partial<ToolSafety> = {}): ToolSafety =>
  ({ effect: 'instant', untrusted, ...more });
const press = (untrusted: Readonly<Record<string, UntrustedKind>> = NONE, more: Partial<ToolSafety> = {}): ToolSafety =>
  ({ effect: 'press', untrusted, ...more });

export const ASK_TOOL_SAFETY: Readonly<Record<string, ToolSafety>> = {
  cvl_whoami: read({ token_name: 'stored_text', name: 'stored_text' }),
  cvl_workspaces_list: read(SITE),
  cvl_recall: read({ statement: 'stored_text' }, { flaggedRows: true }),
  // CVL-649 S5.2: Ask reads cvl_kpi through the door, so this is the public answer (production's archived tool). Ours:
  // the window and the handle we issue, each figure's state, display and sentences, the delta's direction, Home's tiles
  // in our words (orders.note is unstitchedNote's), and the transport's `next` hints (a tool name, our why, a path).
  // A revenue `currency` is the purchase event's own property as the tag sent it, never checked against a code list
  // (revenue's display repeats it, and the mark on `currency` already marks the result); a source or campaign filter is
  // a UTM value. The catalogue twin's flat sentences (conversion_reason, limit, speed_limit) stay listed while
  // apps/mcp-server's door still serves it (until CVL-737).
  cvl_kpi: read({ currency: 'event_name', source: 'utm', campaign: 'utm' }, {
    safe: ['from', 'to', 'time_zone', 'handle', 'data_complete_through', 'attribution_since', 'window_note', 'receipt_url',
      'state', 'reason', 'display', 'comparison_reason', 'direction', 'tile', 'note', 'key', 'label', 'of', 'headline', 'one', 'many', 'site_type',
      'tool', 'why', 'window_handle',
      'conversion_state', 'conversion_reason', 'limit', 'speed_limit'],
  }),
  cvl_sessions_summary: read({ label: 'utm' }),
  // S5.3: production's rows (ids, the kind enum, a date); a funnel's name is a stranger's.
  cvl_funnels_list: read({ name: 'stored_text', path: 'url', path_contains: 'url', event: 'event_name' }, { safe: [...NEXT_SAFE, 'id', 'created_at', 'kind', 'funnel_id', 'path_match'] }),
  cvl_issues_list: read(ERROR, { safe: ['window', 'not_yours_note', 'impact_note', 'owners_note'] }),
  // S5.3: production's issue (its enums, dates, our hash); fix_instruction quotes the error's own message.
  cvl_issue_detail: read({ ...ERROR, stack: 'error_text', sample: 'error_text', fix_instruction: 'error_text' }, {
    safe: [...NEXT_SAFE, ...WINDOW_SAFE, 'fingerprint', 'first_seen', 'last_seen', 'status', 'kind', 'owner', 'owner_source', 'lane', 'how_sure'],
  }),
  // S5.3: production's rows (ids, the status enum, a date). A title is a stranger's, and so is fix_identity (review #2049
  // HIGH): it holds a crawled page's URL (crawl:<url>#id), a draft's (content:<url>), or free text from cvl_propose.
  cvl_proposals_list: read({ title: 'stored_text', url: 'url', path: 'url', fix_identity: 'url' }, { safe: [...NEXT_SAFE, 'id', 'status', 'created_at'] }),
  cvl_replays_list: read({ session_id: 'recording_text', path: 'url', entry: 'url', exit: 'url', entry_path: 'url' }),
  cvl_connections_list: read({ service: 'stored_text' }),
  // S5.3: production's answer is ours throughout: enums, dates, counts said as "2+", our sentences.
  cvl_install_verify: read({ site_url: 'url', url: 'url' }, {
    safe: [...NEXT_SAFE, 'workspace_id', 'state', 'distinct_paths', 'last_event_at', 'last_recorded_at', 'note', 'reason', 'detail'],
  }),
  // S5.3: production's answer (the new row's id and kind); the statement is what was kept.
  cvl_remember: press({ statement: 'stored_text' }, { safe: [...NEXT_SAFE, 'id', 'kind'] }),
  // CVL-770 S24 (S2b): the live door's press-only tool (press-tools.ts; in no catalogue). Its answer: the new funnel's id,
  // the name the card showed and its step count.
  cvl_create_funnel: press({ name: 'stored_text' }, { safe: [...NEXT_SAFE, 'id', 'steps', 'funnel'] }),
  cvl_seo_rank: read(SEO_ROWS),
  cvl_seo_keywords: read(SEO_ROWS),
  cvl_seo_competitors: read({ ...SEO_ROWS, domain: 'url' }),
  cvl_seo_backlinks: read({ ...SITE, anchor: 'web_content', url: 'url', domain: 'url' }),
  cvl_seo_audit: read({ ...PAGE, site_url: 'url', page: 'url' }),
  cvl_seo_ai: read({ siteUrl: 'url', answer: 'web_content', excerpt: 'web_content', question: 'search_term', url: 'url' }),
  cvl_ask: press({ answer: 'web_content', refusal: 'web_content' }),
  cvl_dead_clicks: read(ELEMENT),
  cvl_rage_clicks: read(ELEMENT),
  cvl_form_friction: read({ form: 'form_name', field: 'form_name', path: 'url' }),
  cvl_page_attention: read({ path: 'url', label: 'recording_text', selector: 'recording_text' }),
  cvl_watch: read({ ...TODO, what: 'stored_text' }),
  cvl_live_feed: read({ path: 'url', key: 'event_name', what: 'event_name', country: 'utm' }),
  cvl_page_conversions: read({ path: 'url', label: 'utm' }),
  cvl_page_speed: read({ path: 'url' }),
  cvl_run_crawl: press({ url: 'url' }),
  cvl_site_pages: read(CRAWLED, { safe: ['run_id', 'crawled_at', 'crawl_status', 'as_of', 'sentence', 'next_cursor', 'words_counted', 'limit'] }),
  cvl_page_content: read(CRAWLED),
  cvl_error_brief: read({ ...ERROR, ai_short: 'error_text', ai_full: 'error_text', ticket: 'error_text', app_maker: 'error_text' }),
  cvl_error_fix_shipped: press({ note: 'stored_text' }),
  cvl_crawl_start: press({ url: 'url', reason: 'web_content' }, { fetchArgs: ['url'] }),
  cvl_crawl_status: read({ url: 'url', reason: 'web_content', failure_reason: 'web_content' }),
  cvl_crawl_page: read({ ...CRAWLED, attached: 'screenshot' }),
  cvl_seo_flow: read({ reason: 'web_content' }),
  cvl_seo_keyword: read(SEO_ROWS),
  cvl_seo_opportunities: read(SEO_ROWS),
  cvl_seo_brief: read({ ...SEO_ROWS, heading: 'web_content', text: 'web_content' }),
  cvl_seo_agency_matrix: read(SEO_ROWS),
  cvl_seo_track_keywords: instant(SEO_ROWS, { searchArgs: ['keywords'] }),
  cvl_seo_untrack_keywords: instant(SEO_ROWS),
  cvl_seo_set_competitor_state: press({ domain: 'url' }),
  cvl_seo_brief_keywords: press(SEO_ROWS),
  cvl_seo_opportunity_track: press(SEO_ROWS, { searchArgs: ['keyword'] }),
  cvl_seo_set_keyword_money: press(SEO_ROWS),
  cvl_seo_map_keyword_page: press(SEO_ROWS),
  cvl_seo_add_keywords: press(SEO_ROWS, { searchArgs: ['keywords'] }),
  cvl_seo_run_flow: press(),
  cvl_seo_make_brief: press(SEO_ROWS, { searchArgs: ['keyword'] }),
  cvl_seo_add_market: press(),
  cvl_public_seo_scan: read({ target: 'url', title: 'web_content', name: 'web_content', display: 'web_content' }, { fetchArgs: ['url'] }),
  cvl_public_seo_scan_result: read({ target: 'url', title: 'web_content', name: 'web_content', display: 'web_content' }),
  cvl_public_agent_readiness: read({ target: 'url', name: 'web_content', no_level_reason: 'web_content' }, { fetchArgs: ['url'] }),
  // docs-search.ts: Convertlyft's own public docs, and the query the call sent.
  cvl_docs_search: read(NONE, { safe: ['query', 'title', 'url', 'source', 'excerpt', 'sources', 'unread', 'note'] }),
  cvl_replay_moment: read({ ...ELEMENT, error: 'error_text', event: 'event_name', session_id: 'recording_text', text: 'recording_text', attached: 'screenshot' }),
  cvl_funnel_report: read({ stage_name: 'stored_text', path_contains: 'url', path: 'url', event: 'event_name' }),
  cvl_paths: read({ path: 'url' }),
  cvl_heatmap: read({ ...ELEMENT, attached: 'screenshot' }),
  cvl_seo_serp: press(SERP, { searchArgs: ['keyword'] }),
  cvl_seo_keyword_ideas: press(SERP, { searchArgs: ['keyword'] }),
  cvl_seo_keyword_metrics: press(SERP, { searchArgs: ['keywords'] }),
  cvl_seo_domain_overview: press(SERP, { searchArgs: ['domain'] }),
  cvl_seo_competitor_gap: press({ ...SERP, competitor_url: 'url' }, { searchArgs: ['domain', 'competitor'] }),
  cvl_seo_backlink_profile: press({ ...SERP, anchor: 'web_content' }, { searchArgs: ['domain'] }),
  cvl_seo_link_gap: press({ ...SERP, referring_domain: 'url' }, { searchArgs: ['domain', 'competitors'] }),
  // CVL-621 #2 (came in with the S1 merge): a paid provider read like the backlink profile; its rows are other sites.
  cvl_seo_referring_domains: press({ ...SERP, referring_domain: 'url' }, { searchArgs: ['domain'] }),
  // CVL-853: a paid provider read like keyword ideas; its rows are searches and People-also-ask questions.
  cvl_seo_long_tail: press({ ...SERP, seeds: 'search_term' }, { searchArgs: ['seeds'] }),
  cvl_seo_ai_mentions: press({ ...SERP, question: 'search_term', platform: 'web_content' }, { searchArgs: ['domain'] }),
  cvl_usage: read({ name: 'stored_text', url: 'url' }),
  cvl_page_types: read({ path: 'url', url: 'url', custom_type: 'stored_text', name: 'stored_text' }),
  cvl_seo_sitemaps: read({ site: 'url', source: 'url', message: 'web_content', suggested: 'url' }),
  cvl_seo_submit_sitemap: press({ site: 'url', feedpath: 'url', message: 'web_content' }),
  cvl_set_page_type: instant({ path: 'url', name: 'stored_text' }),
  cvl_page_type_rules: read({ name: 'stored_text', under: 'url', like: 'url' }),
  cvl_remove_page_type_rule: instant({ path: 'url' }),
  cvl_set_recording_paths: press({ pattern: 'url' }),
  cvl_set_site_type: press(),
  cvl_forms: read({ name: 'form_name', sends_to: 'url', path: 'url' }),
  cvl_set_form_purpose: instant({ name: 'form_name' }),
  cvl_event_meanings: read({ name: 'event_name' }),
  cvl_set_event_meaning: instant({ name: 'event_name' }),
  cvl_attribution: read({ label: 'utm', platform: 'utm' }),
  cvl_conversion_paths: read({ platform: 'utm', path: 'utm' }),
  // S5.3: Ask's menu reads it now (the board's successor). Its enums, ids and dates are ours; a title is a stranger's,
  // and problem_key stays unlisted: a key can carry a page path.
  cvl_todos_list: read(TODO, {
    safe: [...NEXT_SAFE, 'tab', 'id', 'area', 'tag', 'status', 'first_seen_at', 'status_changed_at', 'method', 'source', 'next_run_at', 'state', 'todo_id'],
  }),
  cvl_todo_detail: read({ ...TODO, label: 'recording_text', ai_prompt: 'stored_text', change: 'stored_text' }),
  cvl_todo_mark: instant(TODO),
  cvl_seo_check_now: press(SEO_ROWS, { searchArgs: ['keyword'] }),
  cvl_todo_add: instant(TODO),
  cvl_seo_issue_not_a_problem: instant({ page: 'url', issue: 'page_title' }),
  cvl_seo_draft: press({ h1: 'web_content', text: 'web_content', heading: 'web_content', q: 'web_content', a: 'web_content', keyword: 'search_term' }, { searchArgs: ['keyword'] }),
  cvl_seo_draft_status: read({ h1: 'web_content', text: 'web_content', heading: 'web_content', q: 'web_content', a: 'web_content', keyword: 'search_term' }),
  cvl_set_capture: press(),
  cvl_seo_overview: read({ query: 'search_term', page: 'url' }),
  cvl_seo_search_console: read({ query: 'search_term', page: 'url' }),
  cvl_seo_drafts: read({ title: 'web_content', page: 'url' }),
  cvl_seo_ranked_keywords: press({ ...SERP }, { searchArgs: ['domain'] }),
  cvl_seo_draft_publish: press({ published_url: 'url' }),
  cvl_page_baselines: read({ path: 'url' }),
  // shop-journey.ts: the window and our sentences. A bucket's currency is sent by the shop's pixel: not listed.
  cvl_checkout_values: read(NONE, { safe: ['from', 'to', 'time_zone', 'attribution', 'rates', 'limit'] }),
  cvl_traffic_breakdown: read({ key: 'utm', label: 'utm' }),
  cvl_site_search: read({ term: 'search_term' }),
  cvl_checkout_health: read({ button: 'recording_text', page_type: 'stored_text' }),
  cvl_seo_server_logs: read({ url: 'url', label: 'web_content' }),
  cvl_seo_brief_published: press({ url: 'url' }),
  cvl_seo_opportunity_set: press(SEO_ROWS),
  // CVL-878 (site-context.ts): the six fields are what a member typed on the Context screen (0228), which may carry
  // a stranger's words forward like a note or a to-do title. The rest is our own: field keys, a date, our sentences.
  cvl_site_context: read({ overview: 'stored_text', market: 'stored_text', goal: 'stored_text', positioning: 'stored_text', writing: 'stored_text', rivals: 'stored_text' },
    { safe: ['updated_at', 'empty', 'note', 'where'] }),
  // Slice B: the write hands the same six fields back (before, after), so they are marked the same way.
  cvl_set_site_context: press({ overview: 'stored_text', market: 'stored_text', goal: 'stored_text', positioning: 'stored_text', writing: 'stored_text', rivals: 'stored_text' }),
  // CVL-889 S6 (funnel-stopped.ts): each listed visit's landing page and utm source are what the visitor sent; the
  // session id names a recording, as on cvl_replays_list; a step's event key is the site's. Device and channel are ours.
  cvl_funnel_stopped: read({ landing_page: 'url', utm_source: 'utm', session_id: 'recording_text', event: 'event_name', path_contains: 'url' }),
  // CVL-898 (click-map.ts): an element's key is what the visitor's browser sent (two short hashes, shape-checked when it
  // is stored) and the path is the caller's; the status, kind, device, the days and every sentence are ours.
  cvl_click_map: read({ path: 'url', key: 'recording_text' }, { safe: [...WINDOW_SAFE, 'device', 'kind', 'status', 'converted_means', 'counts', 'note', 'since', 'last_day'] }),
  // CVL-994 C8 S2 (workbench.ts). A group's or a filter's value is whatever the site and its visitors sent for that
  // field (a campaign, a referrer, a landing page, a city), so every one is marked. The field keys, the measures, the
  // days, a visitor's id, device, place and step, and every sentence are ours.
  // R2: a revenue's currency is the purchase event's own word, as on cvl_kpi; whether revenue was read and why not are ours.
  cvl_breakdown: read({ values: 'utm', value: 'utm', currency: 'event_name', ranked_by_currency: 'event_name' },
    { safe: [...WINDOW_SAFE, 'counted_from', 'group_by', 'field', 'op', 'measure', 'period', 'counts', 'note', 'revenue_state', 'revenue_reason'] }),
  cvl_breakdown_fields: read({ value: 'utm' }, { safe: [...WINDOW_SAFE, 'key', 'label', 'group', 'definition', 'field', 'op', 'note'] }),
  cvl_visitors_list: read({ first_channel: 'utm', landing: 'url', value: 'utm' }, { safe: [...WINDOW_SAFE, 'id', 'last_seen', 'device', 'place', 'step', 'recording', 'recordings', 'field', 'op', 'note'] }),
  // A fact's value repeats the visitor's channel and landing page; an event's label and type are the site's event names.
  cvl_visitor_trail: read({ value: 'utm', label: 'utm', type: 'event_name', path: 'url', landing: 'url' }, { safe: [...WINDOW_SAFE, 'visitor_id', 'at', 'started', 'device', 'recording', 'recordings', 'note'] }),
  cvl_outbound_links: read({ host: 'url', path: 'url' }, { safe: [...WINDOW_SAFE, 'note'] }),
};

/** The safety fields of a tool, or null: a tool with none is refused (fail closed). */
export function safetyOf(tool: string): ToolSafety | null {
  return Object.hasOwn(ASK_TOOL_SAFETY, tool) ? ASK_TOOL_SAFETY[tool]! : null;
}
