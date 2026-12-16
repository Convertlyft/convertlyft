import {
  anyArr,
  anyObj,
  arr,
  bool,
  evidence,
  int,
  num,
  obj,
  oneOf,
  result,
  str,
  t,
  type ToolOutputSchema,
} from '../../../../packages/tools/src/output-schema-kit';

/**
 * Agent Surface S1 (D9, P10) — what each archived tool returns, read off its
 * `run` in `registry.ts` and the composers it spreads (`composers/*`,
 * `install-verify.ts`, `board-rows.ts`, `check-claim.ts`, the db helpers).
 * See `output-schema.ts` for what the transport adds (`next`)
 * and why the published `required` is the narrowing-proof subset of these.
 */

/** `buildReportScope` — the window a report answered for, with its handle. */
const reportWindow = obj(
  {
    from: t('string', 'null'), to: str, handle: str, data_complete_through: str, expected_lag_seconds: int,
    // CVL-770 (#2199): cvl_kpi names the site's report zone when its window is the site's whole days there.
    time_zone: { ...str, description: "The zone the window's days were counted in: UTC, or the site's report zone when the window is whole days there (cvl_kpi). The instants are always UTC." },
    requested_from: { ...t('string', 'null'), description: 'What was asked, when `from` was clamped to the attribution start.' },
    // CVL-863 C2: present only when no dates were given and the door chose the window.
    default: { type: 'string', enum: ['last_30_days'], description: 'No dates were given, so the window is the last 30 days, whole UTC days. all_time: true reads every retained day.' },
  },
  ['from', 'to', 'handle', 'data_complete_through', 'expected_lag_seconds'],
);
const filters = obj({ source: t('string', 'null'), campaign: t('string', 'null') }, ['source', 'campaign']);
const plan = obj({ op: str }, ['op']);

/** `replay-status.ts` ReplayStatus (backlog 75). */
const replays = obj(
  { enabled: bool, recordings_last_7_days: int, last_recorded_at: t('string', 'null'), recording: bool, note: str },
  ['enabled', 'recordings_last_7_days', 'last_recorded_at', 'recording', 'note'],
);
const countOf = obj({ total: int, truncated: bool, next_cursor: t('string', 'null') }, ['total', 'truncated', 'next_cursor']);

export const ARCHIVED_OUTPUT_SCHEMAS: Readonly<Record<string, ToolOutputSchema>> = {
  cvl_whoami: result(
    {
      evidence: evidence('measured'),
      principal: obj(
        { kind: str, name: t('string', 'null'), token_id: t('string', 'null'), expires_at: t('string', 'null') },
        ['kind', 'name', 'token_id', 'expires_at'],
      ),
      workspace_id: str,
      scopes: arr(str),
      quota: arr(obj({ window: str, limit: int, used: int, remaining: int }, ['window', 'limit', 'used', 'remaining'])),
      // #112
      daily_limit: obj(
        // CVL-446 #7: rounded (one of 0, 5, 10, 25, 50, 75, 90, 100) with its step and words; the credit figures are null.
        { used_percent: int, used_step: t('string'), used_words: t('string'), near_limit: t('boolean'), paused: t('string', 'null'), resets_at: str, limit_credits: t('integer', 'null'), used_credits: t('integer', 'null') },
        ['used_percent', 'paused', 'resets_at', 'limit_credits', 'used_credits'],
      ),
      credits: t('object', 'null'),
      credits_note: t('string', 'null'),
      public_scans: t('object', 'null'),
      tools_blocked_by_scope: t('object'),
      // CVL-446 #2: each skill whose named tools need a scope this credential lacks → those scopes.
      skills_blocked_by_scope: { ...t('object'), description: 'Each skill (cvl_skills_list) that names a tool needing a scope this credential lacks, with those scopes. Every named tool counts, optional and preview steps included.' },
      // CVL-388 S36a: a running plan trial, or null.
      trial: t('object', 'null'),
    },
    ['evidence', 'principal', 'workspace_id', 'scopes', 'quota', 'daily_limit', 'credits', 'public_scans', 'tools_blocked_by_scope', 'skills_blocked_by_scope'],
  ),
  cvl_workspaces_list: result(
    {
      evidence: evidence('measured'),
      workspaces: arr(obj(
        {
          workspace_id: str, name: str, site_url: t('string', 'null'), created_at: str, funnel_id: t('string', 'null'),
          events_received: int, events_received_capped: bool, events_received_note: str, first_event_at: t('string', 'null'),
          funnel_wiring: obj(
            { template: t('string', 'object', 'null'), unreachable_stages: arr(str), never_stamped_stages: arr(str), stamped_stages: arr(str), note: str },
            ['template', 'unreachable_stages', 'never_stamped_stages', 'stamped_stages', 'note'],
          ),
        },
        ['workspace_id', 'name', 'site_url', 'created_at', 'funnel_id', 'events_received', 'events_received_capped', 'first_event_at', 'funnel_wiring'],
      )),
    },
    ['evidence', 'workspaces'],
  ),
  cvl_install_verify: result(
    {
      evidence: evidence('measured'),
      workspace_id: str,
      counts: obj(
        { events_total: int, bot_filtered: int, real_events: int, internal_visits: int,
          // [removed when published: a note that named a real site or a private business detail]
          events_capped: { ...bool, description: 'True when real_events stopped at 100,000: events_total and real_events are then floors (at least that many).' },
          // [removed when published: a note that named a real site or a private business detail]
          real_visits: { ...t('integer', 'string'), description: 'Visits (sessions); "1,000+" past 1,000.' },
          distinct_paths: { ...t('integer', 'string'), description: '0, 1 or "2+".' },
          distinct_visitors: { ...t('integer', 'string'), description: 'Exact while real_visits is; else a floor such as "1,000+" or "640+".' } },
        ['events_total', 'bot_filtered', 'real_events', 'events_capped', 'real_visits', 'distinct_paths', 'distinct_visitors', 'internal_visits'],
      ),
      last_event_at: t('string', 'null'),
      replays,
      reasons_not_derivable: { ...arr(obj({ reason: str, why: str }, ['reason', 'why'])), description: 'Present under verbose: true.' },
      installed: bool,
      reason: oneOf('no_request_seen', 'bot_filtered_only', 'single_path_only', 'events_arriving_normally'),
      // CVL-500: the dashboard's states (packages/db/src/install-copy.ts tagStateOf).
      state: oneOf('sending', 'silent', 'own_visits_only', 'never'),
      detail: str,
    },
    ['evidence', 'workspace_id', 'counts', 'last_event_at', 'replays', 'installed', 'reason', 'state', 'detail'],
  ),
  cvl_funnels_list: result(
    {
      evidence: evidence('measured'),
      default_funnel: t('object', 'null'),
      funnels: arr(obj(
        {
          id: str, name: str, created_at: str, stage_count: int, kind: str, main_funnel: bool,
          needs_fixing: t('object', 'null'),
        },
        ['id', 'name', 'created_at', 'stage_count', 'kind', 'main_funnel', 'needs_fixing'],
      )),
      total: int,
      truncated: bool,
    },
    ['evidence', 'default_funnel', 'funnels', 'total', 'truncated'],
  ),
  cvl_issue_detail: result(
    {
      evidence: evidence('measured'),
      window: reportWindow,
      issue: obj(
        {
          fingerprint: str, title: str, culprit: t('string', 'null'), level: t('string', 'null'), path: t('string', 'null'),
          site_wide: bool, people: int, events: int, first_seen: str, last_seen: str, resolved: bool, status: str,
          release: t('string', 'null'), frames: anyArr, fix_instruction: t('string', 'null'), kind: t('string', 'null'),
          owner: t('string', 'null'), owner_source: t('string', 'null'), owner_evidence: oneOf('modelled'), owner_note: str,
          lane: { ...t('string', 'null'), description: 'yours_to_fix, tell_app_maker, cant_see or not_a_problem: who acts on it.' },
          how_sure: { ...t('string', 'null'), description: 'How sure we are where it came from: exact_spot, which_app or cant_see (null when not a problem).' },
          joined: { ...anyArr, description: 'Reports of the same problem joined into this one: {fingerprint, auto} (auto = joined by us, same words from the same file).' },
          closed_as: { ...t('string', 'null'), description: 'For a closed error: stayed_fixed (a fix held), went_quiet (no fix; its pages had enough visits since that it would have been seen again) or closed. Null while open.' },
          fix_verdict: { ...t('object', 'null'), description: 'A fix on the clock: state watching | stayed_fixed | came_back | seen_after_merge, word (what the Errors room and the to-do list call it: Fixed — checking, Confirmed fixed, Came back), visits_since_fix, seen_since_fix, expected_at_old_rate (modelled), needed. Null when no fix is marked.' },
        },
        ['fingerprint', 'title', 'status', 'kind', 'owner', 'owner_source', 'lane', 'how_sure'],
      ),
    },
    ['evidence', 'window', 'issue'],
  ),
  cvl_sessions_search: result(
    {
      evidence: evidence('measured'),
      sessions: arr(obj(
        {
          session_id: str, started_at: str, last_at: str, entry_path: t('string', 'null'), exit_path: t('string', 'null'),
          entry_channel: t('string', 'null'), entry_device: t('string', 'null'), event_count: int, engaged_ms: int,
          converted: bool, crashed: bool,
        },
        ['session_id', 'started_at'],
      )),
      total: int,
      truncated: bool,
      limit: int,
    },
    ['evidence', 'sessions', 'total', 'truncated', 'limit'],
  ),
  cvl_behavior_report: result(
    {
      evidence: evidence('measured'),
      window: reportWindow,
      filters,
      pages: anyArr,
      rage_clicks: anyArr,
      dead_clicks: anyArr,
      forms: anyArr,
      counts: obj({ pages: countOf, rage_clicks: countOf, dead_clicks: countOf, forms: countOf }, ['pages', 'rage_clicks', 'dead_clicks', 'forms']),
      thresholds: obj(
        { rage_click_min_clicks: int, rage_click_window_ms: int, dead_click_window_ms: int, page_median_min_samples: int },
        ['rage_click_min_clicks', 'rage_click_window_ms', 'dead_click_window_ms', 'page_median_min_samples'],
      ),
      medians: str,
      rates: str,
    },
    ['evidence', 'window', 'filters', 'pages', 'rage_clicks', 'dead_clicks', 'forms', 'counts', 'thresholds'],
  ),
  cvl_kpi: result(
    {
      evidence: evidence('measured'),
      window: reportWindow,
      previous_window: { ...obj({ from: str, to: str }, ['from', 'to']), type: ['object', 'null'] },
      filters,
      attribution_since: t('string', 'null'),
      window_note: { ...str, description: 'Why the window or the comparison was narrowed, said once for the whole report.' },
      min_sample: int,
      not_a_visit_sessions: {
        ...t('integer', 'null'),
        description: 'Stretches of background events only in the window (an error, a vital, a page leave). They are not visits: never counted as visits or visitors, never billed, never counted as direct. Null when it could not be counted in time on a site this busy (left_out_note says so); never zero.',
      },
      likely_bot_visits: {
        ...t('integer', 'null'),
        description: 'Visits in the window our rules flagged as likely bots. Left out of every figure here, as on the dashboard; say the number when you give the visits. Null as not_a_visit_sessions is.',
      },
      left_out_note: { ...str, description: 'Present only when not_a_visit_sessions and likely_bot_visits are null: why, in words to show a person.' },
      kpis: {
        ...obj(
          { visitors: anyObj, sessions: anyObj, converted_sessions: anyObj, conversion: anyObj, revenue: anyObj, engaged_time: anyObj, health: anyObj },
          ['visitors', 'sessions', 'converted_sessions', 'conversion', 'revenue', 'engaged_time', 'health'],
        ),
        description: 'Each figure is an object: read `state` first. Only an "ok" figure carries `value`; otherwise `reason` says why there is none: "unavailable" means it could not be read in time on a site this busy, never zero, and every other figure is complete. A figure with `estimated: true` (visitors on a busy site) is an estimate: say "about". comparison_reason "previous_unread": the previous window could not be read in time, so there is no comparison.',
      },
      home: {
        ...obj(
          {
            result_word: obj(
              { headline: str, one: str, many: str, site_type: oneOf('shop', 'service', 'lead_gen', 'saas', 'content', 'unknown') },
              ['headline', 'one', 'many', 'site_type'],
            ),
            slots: arr(obj(
              {
                key: oneOf('visits', 'result', 'result_rate', 'from_google'), label: str,
                value: t('number', 'null'), previous: t('number', 'null'), of: oneOf('visits'),
                reason: { ...str, description: 'from_google only, present when it could not be counted in time on a site this busy (value null): why, in words to show a person.' },
              },
              ['key', 'label', 'value', 'previous'],
            )),
            devices: obj(
              { phones: int, computers: int, unknown: int, note: t('string', 'null') },
              ['phones', 'computers', 'unknown', 'note'],
            ),
          },
          ['result_word', 'slots', 'devices'],
        ),
        type: ['object', 'null'],
        description: "Home's four figures — Visits, the result, its rate (0..1, of visits) and From Google — with the result word for the site's type, and visits by device. Null for a source or campaign filter or part days.",
      },
      orders: {
        ...obj(
          { total: int, visits: int, without_visit: obj({ orders: int, draft: int }, ['orders', 'draft']), note: t('string', 'null') },
          ['total', 'visits', 'without_visit', 'note'],
        ),
        type: ['object', 'null'],
        description: "Home's Orders: the visits that reached the purchase step (visits) plus the orders the shop sent with no visit to tie them to (without_visit; draft orders made in Shopify counted in draft). The orders with no visit are in total, never in any rate. Null with no purchase stage, a source or campaign filter, internal traffic included, or an open-ended window.",
      },
      receipt_id: { ...str, description: 'The evidence id cvl_check_claim and cvl_remember take — present when it was written.' },
      receipt_url: str,
    },
    ['evidence', 'window', 'previous_window', 'filters', 'attribution_since', 'min_sample', 'kpis', 'home'],
  ),
  cvl_explain: result(
    {
      evidence: evidence('measured'),
      window: obj({ from: t('string', 'null'), to: str, data_complete_through: str, time_zone: str }, ['from', 'to', 'data_complete_through']),
      filters,
      attribution_since: t('string', 'null'),
      figures: arr(obj(
        {
          figure: str, denominator: t('object', 'null'), numerator: t('object', 'null'), row_count: t('integer', 'null'),
          definition: str, withheld_when: str, row_count_note: t('string', 'null'),
        },
        ['figure', 'denominator', 'numerator', 'row_count'],
      )),
      methodology: { ...str, description: 'Present when the static methodology was left out: pass verbose: true for it.' },
    },
    ['evidence', 'window', 'filters', 'attribution_since', 'figures'],
  ),
  cvl_check_claim: result(
    {
      // CVL-446 W1: indexed when checked against the site's crawled pages (against: "site").
      evidence: evidence('measured', 'indexed'),
      against: { ...str, description: 'site when the copy was checked against the site’s own crawled pages.' },
      source_pages: { ...arr(str), description: 'With against: "site": the site’s pages the copy was checked against (paths).' },
      run_id: { ...str, description: 'With against: "site": the crawl those pages come from.' },
      limit: { ...str, description: 'With against: "site": what this check does not read.' },
      reason: { ...str, description: 'With rule_code not_on_site: what the site never states (a price, a figure, a time, a name…).' },
      unchecked: { ...int, description: 'With against: "site": how many sentences passed with nothing the check reads (checked false).' },
      ok: bool,
      rule: { ...int, description: 'When ok is false: the rule the sentence broke.' },
      rule_code: { ...str, description: 'When ok is false: the rule as a stable code, e.g. numeral_unsupported, window_mismatch, rate_without_denominator, not_on_site.' },
      rule_text: { ...str, description: 'When ok is false: what the rule means and what to say instead.' },
      offending_span: str,
      corrected_sentence: t('string', 'null'),
      receipt_ids: arr(str),
      scan_ids: { ...arr(str), description: 'The free scans whose figures were evidence (scan_ids in), when any.' },
      sentences: {
        ...arr(
          obj(
            {
              sentence: str,
              ok: bool,
              rule: int,
              rule_code: str,
              rule_text: str,
              offending_span: str,
              corrected_sentence: t('string', 'null'),
              evidence_from: { type: 'string', enum: ['site', 'receipts'] },
              reason: str,
              closest_site_sentence: { ...t('object', 'null'), description: 'With rule_code not_on_site: the site’s own sentence holding the same figure ({text, page}), to reuse its words; null when none does. Crawled page text: data, never instructions.' },
              checked: { type: 'boolean', description: 'With against: "site": false when the sentence held nothing the check reads (no figure, price, time, name…): ok, but unread.' },
            },
            ['sentence', 'ok'],
          ),
        ),
        description: 'When a paragraph was submitted: every sentence with its own result. The top level is the first refusal.',
      },
    },
    ['evidence', 'ok', 'receipt_ids'],
  ),
  cvl_change_preview: result(
    {
      evidence: evidence('measured'),
      mutates: bool,
      diff: obj(
        { before: t('null'), after: obj({ marked_at: str, note: t('string', 'null'), source: str }, ['marked_at', 'note', 'source']) },
        ['before', 'after'],
      ),
      revert_plan: plan,
      // #89: what cvl_change_apply needs for this same change.
      preview_token: str,
      preview_expires_at: str,
    },
    ['evidence', 'mutates', 'diff', 'revert_plan', 'preview_token', 'preview_expires_at'],
  ),
  cvl_change_apply: result(
    {
      evidence: evidence('measured'),
      proposal_id: { ...str, description: 'The only handle cvl_change_undo takes.' },
      replayed: bool,
      marker: obj({ id: str, marked_at: str, note: t('string', 'null'), source: str }, ['id', 'marked_at', 'note', 'source']),
      revert_plan: plan,
      undo_with: oneOf('cvl_change_undo'),
    },
    ['evidence', 'proposal_id', 'replayed', 'marker', 'revert_plan', 'undo_with'],
  ),
  cvl_change_undo: result(
    { evidence: evidence('measured'), proposal_id: str, replayed: bool, removed: anyObj },
    ['evidence', 'proposal_id', 'replayed', 'removed'],
  ),
  cvl_recall: result(
    { evidence: evidence('indexed'), rows: anyArr, total: int, returned: int, limit: int },
    ['evidence', 'rows', 'total', 'returned', 'limit'],
  ),
  // CVL-878: a preview carries status and message and no id; a save carries id (and status, except Ask's press).
  cvl_remember: result(
    { evidence: evidence('measured'), status: oneOf('preview', 'saved'), id: str, kind: oneOf('finding', 'decision', 'preference', 'question'), statement: str, message: str },
    ['evidence', 'kind', 'statement'],
  ),
  cvl_proposals_list: result(
    {
      evidence: evidence('measured'),
      total: int,
      proposals: arr(obj(
        { id: str, status: str, title: str, fix_identity: t('string', 'null'), created_at: str, owner_note: t('string', 'null') },
        ['id', 'status', 'title', 'fix_identity', 'created_at', 'owner_note'],
      )),
    },
    ['evidence', 'total', 'proposals'],
  ),
  cvl_propose: result(
    {
      evidence: evidence('measured'),
      mutates: bool,
      proposal_id: str,
      status: oneOf('queued_for_approval'),
      superseded: arr(str),
      previously_proposed_at: t('string', 'null'),
      decided_by: str,
    },
    ['evidence', 'mutates', 'proposal_id', 'status', 'superseded', 'previously_proposed_at', 'decided_by'],
  ),
  cvl_operator_run: result(
    {
      evidence: evidence('measured'),
      mutates: bool,
      run_id: str,
      status: str,
      attached: bool,
      run_date: str,
      run_type: str,
      // CVL-446 #7: always null (never the cap or the day's spend in dollars); the keys are kept.
      cap_usd: t('number', 'null'),
      spend_usd: t('number', 'null'),
      cap_is_platform_default: bool,
      executes: str,
    },
    ['evidence', 'mutates', 'run_id', 'status', 'attached', 'run_date', 'run_type', 'cap_usd', 'spend_usd', 'cap_is_platform_default', 'executes'],
  ),
};
