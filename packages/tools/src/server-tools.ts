import { PRICING } from '../../db/src/owner-words';
import { NO_ARGS, type ToolSpec } from './spec';
import { ERROR_TOOL_SPECS } from './error-tool-specs';
import { CRAWL_TOOL_SPECS } from './crawl-tool-specs';
import { SEO_BRIEF_PUBLISHED_SPEC, SEO_CHECK_NOW_SPEC, SEO_NOT_A_PROBLEM_SPEC, SEO_OPPORTUNITY_SET_SPEC, SEO_ROOM_TOOL_SPECS, SITEMAP_TOOL_SPECS } from './seo-room-tool-specs';
import { SEO_DRAFT_SPECS, SEO_DRAFTS_LIST_SPEC, SEO_DRAFT_PUBLISH_SPEC } from './seo-draft-tool-specs';
import { SEO_OVERVIEW_SPEC } from './seo-overview-tool-specs';
import { SEO_SEARCH_CONSOLE_SPEC } from './seo-search-console-tool-specs';
import { SEO_SERVER_LOGS_SPEC } from './seo-server-logs-tool-specs';
import { PUBLIC_TOOL_SPECS } from './public-tool-specs';
import { BEHAVIOUR_TOOL_SPECS } from './behaviour-tool-specs';
import { HEATMAP_TOOL_SPECS } from './heatmap-tool-specs';
import { PAGE_TYPE_FILTER, PAGE_TYPE_TOOL_SPECS, PAGE_TYPE_WRITE_TOOL_SPECS, SITE_TYPE_TOOL_SPECS } from './page-type-tool-specs';
import { FORM_PURPOSE_TOOL_SPECS } from './form-purpose-tool-specs';
import { EVENT_MEANING_TOOL_SPECS } from './event-meaning-tool-specs';
import { LONG_TAIL_SPEC, RANKED_KEYWORDS_SPEC, REFERRING_DOMAINS_SPEC, RESEARCH_TOOL_SPECS, SPEND_INPUTS, USAGE_TOOL_SPECS } from './research-tool-specs';
import { CAPTURE_TOOL_SPEC, RECORDING_PATH_TOOL_SPECS } from './recording-path-tool-specs';
import { TODO_ADD_SPEC, TODO_TOOL_SPECS } from './todo-tool-specs';
import { SHOP_JOURNEY_TOOL_SPECS } from './shop-journey-tool-specs';
import { SET_SITE_CONTEXT_SPEC, SITE_CONTEXT_SPEC } from './site-context-tool-specs';
import { FUNNEL_STOPPED_SPEC } from './funnel-stopped-tool-specs';
import { CLICK_MAP_SPEC } from './click-map-tool-specs';
import { WORKBENCH_TOOL_SPECS } from './workbench-tool-specs';

/**
 * THE SERVER DOOR'S TWENTY-ONE TOOLS — name, title, description, JSON Schema,
 * class (docs/DESIGN.md §10d.3).
 *
 * THESE STRINGS USED TO LIVE IN `apps/mcp-server/lib/tools/*.ts`, beside the
 * `run` that answers them. They were moved here whole, by a script that read
 * the live catalogue rather than by retyping, and the tool files now spread
 * `spec(name)` instead of declaring any of it. That is the difference between
 * one registry and two copies with a parity test: after this move there is
 * nothing on the server side left to drift.
 *
 * ORDER IS PUBLISHED. `tools/list` returns this array's order and a client that
 * caches a list keyed on position is a client this order must not shuffle
 * under. `cvl_whoami` is first because a credential that cannot introspect
 * itself turns every 403 into "ask a human"; `cvl_recall` sits before the tools
 * whose answers it should be read against.
 *
 * `surfaces: ['mcp', 'rest']` ON EVERY ONE, AND NO `web`. That is a decision,
 * not an omission: these tools authenticate a personal access token and read a
 * Postgres driver. The browser has neither. What the app registers in a tab
 * (`web-tools.ts`) is a different set answering the same questions off the
 * session the owner is already signed in with.
 *
 * `class` ON THE SERVER DOOR MEANS WHAT §10d.2 SAYS IT MEANS, but the press
 * happened earlier: a PAT carrying `memory:write` or `operator:run` is a
 * credential an owner minted deliberately, ticking that verb. In a tab there is
 * no such credential and no such tick, which is why the browser adapter refuses
 * to execute the same class at all. Same blast radius, two moments of consent.
 */
export const SERVER_TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'cvl_whoami',
    title: 'What this credential is',
    description:
      'Which workspace this token reads, which scopes it holds, when it stops working, and how much of its call budget is left. Demands no scope — call it first when anything else returns a refusal, because it names exactly what is missing.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: [],
    untrustedContent: true,
  },
  {
    name: 'cvl_workspaces_list',
    title: 'Workspaces this credential reads',
    description:
      'The workspaces this token can read. A personal access token is bound to exactly one, so this returns exactly one — call it to learn the workspace id every other tool reports on.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['workspaces:read'],
    mirrors: '/api/workspaces',
    untrustedContent: true,
  },
  {
    name: 'cvl_recall',
    title: 'What this workspace already concluded',
    description:
      'What was found before, with the evidence behind each, decisions somebody took, preferences to respect, and questions nobody answered. CALL THIS FIRST. Deriving a conclusion this workspace already reached, and reaching a different one, is the failure this ledger exists to prevent.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['finding', 'decision', 'preference', 'question'],
          description: 'Read one kind only.',
        },
        since: {
          type: 'string',
          description: 'Only rows recorded on or after this ISO timestamp.',
        },
        limit: {
          type: 'number',
          description: 'How many rows. Ceiling 50.',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['memory:read'],
    mirrors: '/api/memory',
    narrowWith: ['kind', 'since', 'limit'],
    untrustedContent: true,
  },
  {
    name: 'cvl_kpi',
    title: 'Headline numbers',
    description:
      'Visitors, visits, sales or enquiries and page speed over a date range, counted from events this workspace received. Internal traffic and known bots are excluded. If it reads zero, call cvl_install_verify before concluding the numbers fell. Visits are counted on the day they started, as on Home, so a visit that runs past midnight counts on its first day; the crash-free rate counts visits with an unhandled error. A window too large to count with a source or campaign filter or with part days on a busy site is refused as window_too_large: ask for whole days without the filter, or fewer days. home: Home’s four figures — Visits, the result, its rate and From Google — with the result word for the site’s type, and visits by device.',
    inputSchema: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.',
        },
        to: {
          type: 'string',
          description: 'Last day to count, as YYYY-MM-DD. Defaults to today.',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read', 'reports:read'],
    mirrors: '/api/reports/kpi',
    narrowWith: ['from', 'to'],
  },
  {
    name: 'cvl_sessions_summary',
    title: 'Visits and where they came from',
    description:
      'Visit counts, the crash-free rate, the median engaged time, the split by channel, and sources: the nine rows Traffic › Sources shows (Paid ads, Typed or bookmarked, Google & other search, Social, Your campaign links, AI tools, Other websites, Email, We couldn’t tell), each with visits, results (sales, enquiries or sign-ups) and rate; their visits add up to the visits counted. Visits that looked like bots are left out of every count; the Typed or bookmarked row says how many came in that way (likely_bots). All time by default; pass from and to (YYYY-MM-DD, the site’s own days) for a chosen window. Internal traffic is left out, as on cvl_kpi.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Omit both from and to for all time.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
    mirrors: '/api/sessions-summary',
    narrowWith: ['from', 'to'],
  },
  {
    name: 'cvl_funnels_list',
    title: 'The funnels this site has',
    description:
      'The workspace funnels and their steps. Two kinds come back and they are not the same thing: a stage_model is the stage map ingest uses to label events, and there is at most one; a steps funnel is a path somebody named. Key on the ids, never on a name or a position — a name is a label and a position is rewritten on every save.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/funnels',
    untrustedContent: true,
  },
  {
    name: 'cvl_issues_list',
    title: 'JavaScript errors, grouped',
    description:
      'The errors visitors hit, grouped by fingerprint and ordered by when each was last seen; on each page the ones that hit a buying page (product, cart, checkout, contact, booking, sign-up) come first. Each says its visits and buying_page_visits (all time). All time by default; pass from and to (YYYY-MM-DD, the site’s own days) for the groups seen inside a window. dormant is true for an open group not seen for 14 days. truncated says whether more follow; pass next_cursor as cursor for them. Pass a fingerprint to cvl_issue_detail for one group in full.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'How many groups to return. Default 25, ceiling 200.',
        },
        cursor: { type: 'string', description: 'The next_cursor of the previous answer, unchanged, for the groups after it.' },
        from: { type: 'string', description: 'First day, as YYYY-MM-DD. Omit both from and to for all time.' },
        to: { type: 'string', description: 'Last day, as YYYY-MM-DD.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['issues:read'],
    mirrors: '/api/issues',
    narrowWith: ['limit', 'from', 'to'],
    untrustedContent: true,
  },
  {
    name: 'cvl_issue_detail',
    title: 'One error group',
    description:
      'One error group named by its fingerprint — when it was first and last seen, how many times it fired, and whether somebody has marked it resolved. Get fingerprints from cvl_issues_list.',
    inputSchema: {
      type: 'object',
      properties: {
        fingerprint: {
          type: 'string',
          description: 'The fingerprint from cvl_issues_list.',
        },
      },
      required: ['fingerprint'],
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['issues:read'],
    mirrors: '/api/issues/[fingerprint]',
    untrustedContent: true,
  },
  {
    name: 'cvl_proposals_list',
    title: 'Changes waiting for approval',
    description:
      'The changes queued for a person to approve, reject or that have already been applied. Read-only — approving and applying are owner actions and this door performs neither.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            // S17. Kept in the SAME ORDER as PROPOSAL_STATUSES — the drift
            // test compares the two lists element for element, because this
            // package cannot import that constant (it is compiled into the
            // browser bundle and `packages/db` reaches a Postgres driver).
            'drafted',
            'queued_for_approval',
            'approved',
            'applying',
            'applied',
            'apply_failed',
            'rejected',
            'superseded',
            'reverting',
            'reverted',
            'revert_failed',
          ],
          description: 'Which queue to read. Defaults to what is waiting for approval.',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['proposals:read'],
    mirrors: '/api/proposals',
    narrowWith: ['status'],
    untrustedContent: true,
  },
  {
    name: 'cvl_replays_list',
    title: 'Visit recordings held',
    description:
      'The visit recordings (session replays) this workspace has kept, newest first. Recording captures the STRUCTURE of a visit — what was reached, clicked and typed into, as lengths, never the content typed. This tool returns the index, not the recordings.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'How many recordings to list. Default 25, ceiling 200.',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['replays:read'],
    mirrors: '/api/replays',
    narrowWith: ['limit'],
    untrustedContent: true,
  },
  {
    name: 'cvl_connections_list',
    title: 'Connected accounts',
    description:
      'Which third-party accounts this workspace has connected — Search Console, Business Profile — and whether each one is still working or needs reconnecting.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['workspaces:read'],
    mirrors: '/api/connections',
    untrustedContent: true,
  },
  {
    name: 'cvl_install_verify',
    title: 'Is the tag actually sending',
    description:
      'Whether the tracking snippet is live, measured from events we received rather than from the file we pushed. Returns the last event we saw, how many arrived in the last day, and whether visits are being recorded (replays). Call this before concluding anything from a report that reads zero.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['workspaces:read'],
    mirrors: '/api/install-verify',
  },
  {
    name: 'cvl_remember',
    title: 'Record a conclusion',
    description:
      'Append one row to this workspace decision ledger. A claim about this workspace data (kind finding) must name the evidence id (receipt_id) that produced it and the window it covers — call a report tool first and pass its receipt_id. A decision, preference or question needs neither. This records what you concluded; it changes no measurement and touches nothing on the site.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['finding', 'decision', 'preference', 'question'],
          description: 'finding, decision, preference or question.',
        },
        statement: {
          type: 'string',
          description: 'What to record, in one or two plain sentences.',
        },
        receipt_id: {
          type: 'string',
          description: 'Required for a claim about the data (kind finding): the evidence id of the call the figure came from.',
        },
        from: {
          type: 'string',
          description: 'First day the claim covers. Omit for all time.',
        },
        to: {
          type: 'string',
          description: 'Required for a claim about the data (kind finding): the last day it covers.',
        },
        window_from: { type: 'string', description: 'Older name for from, still accepted.' },
        window_to: { type: 'string', description: 'Older name for to, still accepted.' },
      },
      required: ['kind', 'statement'],
    },
    class: 'write',
    surfaces: ['mcp', 'rest'],
    scopes: ['memory:write'],
    mirrors: '/api/memory',
    keepFields: ['id'],
    untrustedContent: true,
  },
  {
    name: 'cvl_seo_rank',
    title: 'Search rankings',
    description:
      'Where this site ranks for its tracked keywords, per market and device, with the newest observation per keyword and a per-keyword history. Checked daily in the top 10 (weekly on Free) · positions 11–100 every 2 weeks, a few searches each day: between those checks a search past 10 shows its last deep position, marked from: weekly (the field keeps its name; never a drop). status is the honesty model: ranked, not_seen within the depth that was paid for (never "not ranking"), or missing — we could not measure. Served from stored rank checks; asks the provider nothing. `rows` (SEO room, 2026-10-07): one page of tracked searches with your position, change over 28 days, and each used rival’s position from the same check, on the device named in `device`. positions and history cover this page’s searches only. history: primary market only. Nothing tracked yet: nothing_tracked is true and suggested_next names cvl_seo_track_keywords. Each row carries landing: how often the page Google shows turns visits into results (results of visits, 56 days; the site’s rate when the page has under 30 visits, estimated: true). depth is how deep the market is checked; suggest_to_track lists Search Console searches at positions 4–20 not tracked yet, money pages first — track them with cvl_seo_track_keywords.',
    inputSchema: {
      type: 'object',
      properties: {
        market: { type: 'integer', minimum: 1, description: 'Market as a location code (location_code is accepted too). Omit for the primary market.' },
        location_code: { type: 'integer', minimum: 1, description: 'Older name for market, still accepted.' },
        device: { type: 'string', enum: ['desktop', 'mobile'], description: 'Whose rows to read in that market: desktop (a computer) or mobile (a phone). Omit for the market’s primary device.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per page, at most 50 (the default). A page is shorter than this when the full one would pass the answer size limit: truncated is true and next_cursor continues after its last row.' },
        cursor: { type: 'string', description: 'The next_cursor value from the previous page of rows.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/rank',
    untrustedContent: true,
  },
  {
    name: 'cvl_seo_keywords',
    title: 'Keyword research on file',
    description:
      'The keyword research this workspace already bought — every pull, and the newest grid a page at a time (latest.results, latest.results_count, grid_cursor): volume, difficulty, CPC, intent, twelve-month trend per keyword. Re-reading stored research is instant. `rows` (SEO room, 2026-10-07): the merged keyword list per page — crawl topics, Search Console queries and search data, each tagged by source, with the money flag and page_url; no-volume searches carry null, never 0, and Search Console figures are null until the first pull lands (search_console: pending). trend: true adds twelve months of volume per row. Volume, difficulty, CPC and trend are the provider’s estimates (estimates.evidence: modelled).',
    inputSchema: {
      type: 'object',
      properties: {
        market: { type: 'integer', minimum: 1, description: 'Market as a location code (location_code is accepted too). Omit for the primary market.' },
        location_code: { type: 'integer', minimum: 1, description: 'Older name for market, still accepted.' },
        source: { type: 'string', enum: ['crawl', 'gsc', 'search'] },
        money: { type: 'boolean' },
        q: { type: 'string', description: 'Part of the search text.' },
        trend: { type: 'boolean', description: 'Add twelve months of estimated volume to each row and grid row (pages of 25 at most). Default false.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per page, at most 50 (the default).' },
        cursor: { type: 'string', description: 'The next_cursor value from the previous page of rows.' },
        grid_cursor: { type: 'string', description: 'The latest.grid_next_cursor value, for the next page of the research grid.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/keywords',
    untrustedContent: true,
  },
  {
    name: 'cvl_seo_competitors',
    title: 'Search competitors',
    description:
      'Who competes with this site in search: the owner-tiered list (suggested, primary, secondary) with the vendor\'s own intersection and position figures (the first `limit`, competitors_count of all), and which domains actually appeared on this site\'s paid-for result pages this month (the newest 30, sightings_count of all). `rows` (SEO room, 2026-10-07): competitors scored on your money keywords — shared money keywords, top-3 count, average position — labelled business / local / authority / directory, and whether each is used, pinned or dismissed, a page at a time.',
    inputSchema: {
      type: 'object',
      properties: {
        market: { type: 'integer', minimum: 1, description: 'Market as a location code (location_code is accepted too). Omit for the primary market.' },
        location_code: { type: 'integer', minimum: 1, description: 'Older name for market, still accepted.' },
        lane: { type: 'string', enum: ['business', 'local', 'authority', 'directory'] },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per page, at most 50 (the default).' },
        cursor: { type: 'string', description: 'The next_cursor value from the previous page of rows.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/competitors',
    untrustedContent: true,
  },
  {
    name: 'cvl_seo_backlinks',
    title: 'Backlink standing',
    description:
      'How many domains and pages link to this site, snapshot by snapshot, and the newest link-gap read as the SEO room shows it: domains linking to the rivals in use (linkGapRivals) but not here. Sites scored over 30 for spam, and sites with neither a spam score nor a rank, are hidden and counted (linkGapsHidden). Served from stored pulls.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/backlinks',
    untrustedContent: true,
  },
  {
    name: 'cvl_seo_audit',
    title: 'Site audit',
    description:
      'The latest full crawl of this site as a summary (a newer list re-check, a 0-page run or a crawl still running never replaces it; full_run names it then, and a re-check clears what it no longer finds): the run (run_id, status, pages crawled), the issues it found in lanes (you_fix, developer, not_a_problem), counted by severity and listed by id with how many pages each touches (the first 10 with up to 3 sample paths), the ten pages people land on most over four weeks of measured visits, the crawl-over-crawl changes and past runs. One issue in full — its fix text and sample pages — with issue: "<id>". Page rows a page at a time with limit and cursor; a crawl whose rows stay on the crawler (run.rows_on_crawler) is read with cvl_site_pages.',
    inputSchema: {
      type: 'object',
      properties: {
        issue: { type: 'string', description: 'An issue id from the list (the findings field), to get its fix text and sample pages.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Also list page rows, this many (default 25, at most 100).' },
        cursor: { type: 'string', description: 'The next_cursor value from the previous page of rows.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/audit',
    untrustedContent: true,
    // Named in the over-ceiling refusal (backlog item 6): one row per page of the same crawl.
    alternate: 'cvl_site_pages',
  },
  {
    name: 'cvl_seo_ai',
    title: 'AI-assistant visibility',
    description:
      'Whether AI assistants mention this site: per-platform mention counts and each tracked question with what was cited. Provenance is the vendor\'s tracked prompt panel — a drawn sample, never "in ChatGPT" as a whole.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    mirrors: '/api/seo/ai',
    untrustedContent: true,
  },
  {
    name: 'cvl_ask',
    title: 'Ask the agent',
    description:
      'One conversational turn with this workspace agent — the same engine the owner chat runs. It reads the stored measurements, may load domain expertise, and answers in plain English where every figure is a citation from a real reading; an answer that cannot be grounded is refused rather than invented. Spends against the workspace daily ceiling. Pass conversation_id from a previous result to continue a thread.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The message, in plain words. Up to 2,000 characters.',
        },
        conversation_id: {
          type: 'string',
          description: 'A conversation id from a previous cvl_ask result, to continue that thread.',
        },
      },
      required: ['question'],
    },
    class: 'spend',
    surfaces: ['mcp', 'rest'],
    scopes: ['operator:run'],
    // Ask has always answered on the production door for a token holding
    // operator:run; that scope is its opt-in on every door (Agent Surface S0).
    executesWithScope: 'operator:run',
    mirrors: '/api/ask',
    narrowWith: ['question'],
    keepFields: ['conversation_id'],
    untrustedContent: true,
  },
  /*
   * THE FRICTION READINGS (2026-08-31). The tracker has recorded dead clicks,
   * rage clicks and form abandons since CVL-336, and `packages/db/src/behavior.ts`
   * has queried them correctly for just as long — but no tool exposed them, so
   * the assistant asked "what are people clicking that does nothing?" answered
   * with JavaScript errors, which were the nearest thing it could see.
   * `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §1 has the transcript.
   */
  {
    name: 'cvl_dead_clicks',
    title: 'Clicks that got no answer',
    description:
      'Where people click and nothing happens: the tag’s own dead-click events (no change on the page, no scroll, no navigation within 2.5 seconds), minus the clicks something answered — a link with a destination, or a call, message or download the click opened. The same count the Stuck spots page and the heatmap show. On phones it also counts swipes that moved nothing, apart: `clicks` are dead clicks (make the control answer), `swipes` are dead swipes (make the card or carousel move, or stop it looking swipeable). Grouped by page and element; `label`, `element`, `clicks` and `people` are the field names every behaviour tool uses. Days are the site’s own days (window.time_zone). truncated says whether more rows follow; pass next_cursor as cursor for them.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
        limit: { type: 'number', description: 'How many rows. Default 8, ceiling 200.' },
        cursor: { type: 'string', description: 'The next_cursor of the previous answer, unchanged, for the rows after it. Same window.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
    narrowWith: ['from', 'to', 'limit'],
  },
  {
    name: 'cvl_rage_clicks',
    title: 'Where people click in frustration',
    description:
      'Bursts of repeated clicking on the same element — the signal of somebody hammering a control that is not responding. Counted as BURSTS, not as clicks: one person, one tantrum, one row. Use it for "where are people getting stuck" and "what is frustrating people". Days are the site’s own days (window.time_zone). truncated says whether more rows follow; pass next_cursor as cursor for them.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
        limit: { type: 'number', description: 'How many rows. Default 8, ceiling 200.' },
        cursor: { type: 'string', description: 'The next_cursor of the previous answer, unchanged, for the rows after it. Same window.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
    narrowWith: ['from', 'to', 'limit'],
  },
  {
    name: 'cvl_form_friction',
    title: 'Forms people start and do not finish',
    description:
      'Per form: how many visits focused a field, how many submitted, how many submits the site then refused with a failed request, and the gap. completion_rate is a fraction (0.25 is a quarter) of starts that submitted without being refused; it is null under 30 starts and over zero starts. Days are the site’s own days (window.time_zone).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
  },
  {
    name: 'cvl_page_attention',
    title: 'How far down a page people get',
    description:
      'Per page: views, how far down a typical visit scrolls, and how long it stays engaged. The reading for "is anyone seeing this", for anything about the fold, and for deciding whether a call-to-action sits where people actually reach. One reading per visit; a median from fewer than 30 visits is null and the sample count says how many there were. Pass path for one page. Days are the site’s own days (window.time_zone).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
        limit: { type: 'number', description: 'How many rows. Default 8, ceiling 200.' },
        cursor: { type: 'string', description: 'The next_cursor of the previous answer, unchanged, for the rows after it. Same window.' },
        path: { type: 'string', description: 'One page, exactly as it appears in pages (starting with /).' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
    narrowWith: ['from', 'to', 'limit'],
  },
  {
    name: 'cvl_watch',
    title: 'What tripped since the last look',
    description:
      'What the live watcher has flagged on this site and not seen fixed, and nobody said is Not a problem: the tag going quiet, an error group that was not here yesterday, dead or rage clicking concentrating on one element, a form losing the people who start it. Each line is the trigger’s own arithmetic, not a diagnosis — quote it, then read the thing it points at. It also answers as cvl_todos_list does with area urgent (tab, todos, counts, checks_delayed): those are the same trips as to-dos, to mark with cvl_todo_mark. An empty list means nothing the watcher covers is tripping, which is not the same as nothing being wrong.',
    inputSchema: { type: 'object', properties: {} },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
  },
  {
    name: 'cvl_live_feed',
    title: 'What the Live page is showing',
    description:
      'The newest events this site has sent, internal traffic excluded, newest first — the same rows the Live page draws. Use it to say WHEN something last arrived, and to avoid contradicting a page the person is looking at. An empty list means the tag is not sending, which is not the same as a quiet day.',
    inputSchema: { type: 'object', properties: {} },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
  },
  {
    name: 'cvl_page_conversions',
    title: 'Which pages the sales and enquiries came from',
    description:
      'Visits, and visits that BOUGHT or got in touch, broken down by the page people landed on, with the share that did for each. This is the reading for "which pages did the sales come from", "which landing pages convert", "where do my customers arrive", and any question that pairs a page with a sale or enquiry. Attribution is the ENTRY page — the visit’s first page view in the window, the same count cvl_paths gives as started — not the page the purchase event fired on. Each page carries its page_type (see cvl_page_types); type narrows to one page type. source answers one source’s landing pages instead (Traffic › Sources): each page’s visits, results and rate against the source’s own rate, compared only when the page was expected to have at least 5.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
        type: PAGE_TYPE_FILTER,
        source: {
          type: 'string',
          enum: ['paid', 'direct', 'organic_search', 'social', 'campaign', 'ai_tools', 'referral', 'email', 'unknown'],
          description: 'One source’s landing pages, as Traffic › Sources counts them (the nine of cvl_sessions_summary sources).',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
  },
  {
    name: 'cvl_page_speed',
    title: 'How fast each page is',
    description:
      'Load speed BY PAGE: largest contentful paint, interaction to next paint and layout shift, each at the 75th percentile: three visits in four were this fast or faster. This is the reading for "which page is slow", "why did speed change", and the follow-up to a page_slow alarm. cvl_kpi reports one figure for the whole site; this one names the page. Pages with fewer than 30 readings are left out rather than reported thin. Days are the site’s own days (window.time_zone).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD. Defaults to today.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read'],
  },
  /*
   * THE SITE ITSELF (2026-09-01). Asked to understand what a site sells, Ask
   * answered "I cannot read your live pages from here" while the spider held
   * every page. And the only crawl verb ran from the browser, so the MCP door
   * could not start one. These three run in-process against the spider —
   * crawler token plus workspace header, nothing a browser holds — so they
   * work from every door alike. apps/mcp-server/lib/tools/site.ts.
   */
  {
    name: 'cvl_run_crawl',
    title: 'Crawl this site',
    description:
      'Start a crawl of this workspace’s own site with the Convertlyft spider: every page’s status, title, description, headings, words and technical issues. A first-party crawler, not a paid provider; it counts toward the plan’s “' + PRICING.pagesScanned + '”, at most max_pages (dry_run: true says how many pages are left and checks nothing). It starts immediately and runs for a few minutes, or for hours when it reads thousands of pages (it stops at 8 hours); the SEO tab follows it live, and cvl_site_pages / cvl_page_content read it once it has finished. Use it when the person asks for a crawl or an audit, or when they ask about their pages and no crawl exists yet.',
    inputSchema: {
      type: 'object',
      properties: {
        max_pages: { type: 'number', description: 'How many pages to crawl at most. Defaults to the site’s saved number, else 5,000; the ceiling is 5,000.' },
        // #90: the spend class's two inputs (research-tool-specs.ts).
        ...SPEND_INPUTS,
      },
    },
    class: 'write',
    surfaces: ['mcp', 'rest'],
    // #88: crawling this site is a crawl, so crawl:run, the same opt-in cvl_crawl_start runs under.
    scopes: ['crawl:run'],
    executesWithScope: 'crawl:run',
    keepFields: ['run_id'],
  },
  {
    name: 'cvl_site_pages',
    title: 'The pages on this site',
    description:
      'Every page the newest crawl found, one row each: path, status, title, H1, meta description, word count, how many technical issues it has and the worst of them, whether it is indexable, and (when the crawl kept its link graph) in_links and orphan. This is the reading for "what is on my site", "which pages are thin", "which pages have no description", "which pages does nothing link to", and the list to pick a page from before reading it with cvl_page_content. Rows are the spider’s own; nothing here is computed. Paged: limit rows at a time, truncated says more exist, next_cursor fetches them. Never more rows than the crawl’s page limit. Refuses when the site has never been crawled and names cvl_run_crawl. Each row carries its page_type (see cvl_page_types); type narrows to one page type across the whole crawl.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many pages to list. Defaults to 60; the ceiling is 100.' },
        cursor: { type: 'string', description: 'The next_cursor value from the previous page.' },
        type: PAGE_TYPE_FILTER,
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    untrustedContent: true,
  },
  {
    name: 'cvl_page_content',
    title: 'What one page says',
    description:
      'One crawled page’s own words: its title, meta description, H1, the headings in order, the main text with the site chrome stripped, the word count, whether a browser drew it (rendered), and the technical issues the crawl raised on it as {id, severity, title, detail} — detail names what tripped it, such as which social tags are missing. issues holds what Site audit counts, the same set as cvl_seo_audit; an issue it leaves out (marked on purpose or not a problem, a noindex expected on this kind of page, not a ranking factor, or an outside link only a bot wall answered) comes apart in not_in_audit, with why. The fix text for each issue id comes once, in fix_catalog, with fixes: true. This is the reading for "what does my pricing page say", "what are we selling", "rewrite the title of /about", and the facts an SEO content brief for that page is built from. The text is the page’s, quoted, never summarised here. Takes the page’s path, like /pricing. A page the newest crawl does not hold is refused as page_not_in_crawl.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The page to read: its path such as /pricing, or its full url.' },
        fixes: { type: 'boolean', description: 'Also return fix_catalog: the fix text for each issue id, once. Default false.' },
      },
      required: ['path'],
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
    narrowWith: ['path'],
    untrustedContent: true,
  },
  // APPENDED, NEVER SHUFFLED. The Errors room's brief and "the fix is live" (Task 15) — in their own
  // file because this one is past the 500-line cap.
  ...ERROR_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. The crawl API (2026-10-06) — crawl any public site, follow it, read a page.
  ...CRAWL_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. The SEO room rebuild (2026-10-07): chain status, keyword detail,
  // opportunities, briefs, the agency matrix, the free writes under seo:write, two paid requests.
  ...SEO_ROOM_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. The no-account door (Agent Surface S5): free scan, its result, agent
  // readiness from the same crawl, and a docs search — callable with no token.
  ...PUBLIC_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Agent Surface S8 (D11, D12): one moment of a visit, the funnel
  // report and the paths report.
  ...BEHAVIOUR_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Agent Surface S7 (D10): one page's heatmap, as data and a picture.
  ...HEATMAP_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Agent Surface S11 (D17, D31): SEO research on any domain inside the
  // daily limit, and usage and budget on request.
  ...RESEARCH_TOOL_SPECS,
  ...USAGE_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT18): what each page is for, with its visits.
  ...PAGE_TYPE_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Owner decisions Q48/Q49 (2026-10-14): Search Console sitemaps —
  // the read, and the one submit (a preview unless confirm: true).
  ...SITEMAP_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT19): a connected app sets them — a preview unless
  // the call says dry_run:false — and reads and removes your page type rules.
  ...PAGE_TYPE_WRITE_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Owner ruling Q51: which pages the tag masks or skips (a preview
  // unless confirm: true).
  ...RECORDING_PATH_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT27): a connected app sets what kind of site this
  // is — a preview unless the call says dry_run:false.
  ...SITE_TYPE_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT25): what each form is for — the read, and the
  // owner's correction (a preview unless the call says dry_run:false).
  ...FORM_PURPOSE_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT26): what the site's own events mean — the read,
  // and the owner's correction (a preview unless the call says dry_run:false).
  ...EVENT_MEANING_TOOL_SPECS,
  {
    name: 'cvl_attribution',
    title: 'Which channels earned the sales',
    description:
      "Each sale, enquiry or sign-up shared out across the visits the buyer made before it, by where each visit came from and the platform (Paid search ads · Google, Social · Instagram). Any of the six models side by side, from one read: first, last, last_non_direct (default), linear, position (40/20/40), time_decay. Counted from this site's own visits; a path cannot follow one person across devices unless the site identifies them.",
    inputSchema: {
      type: 'object',
      properties: {
        models: {
          type: 'array',
          items: { type: 'string', enum: ['first', 'last', 'last_non_direct', 'linear', 'position', 'time_decay'] },
          maxItems: 6,
          uniqueItems: true,
          description: 'The models to compare, each once (all six allowed). Default ["last_non_direct"].',
        },
        from: { type: 'string', description: 'First day of sales, enquiries or sign-ups to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day of sales, enquiries or sign-ups to count, as YYYY-MM-DD. Defaults to today.' },
        lookback: { type: 'integer', enum: [7, 14, 30, 60, 90], description: 'How many days before each sale, enquiry or sign-up a visit still counts toward it. Default 30.' },
        goal: { type: 'string', description: 'What counts: purchase (the default, the purchase stage) or any event key, e.g. form_submit, signup_joined, contact_click. A form key (form_start, form_submit, form_abandon) counts only real forms: those named Contact, Lead or Sign-up.' },
        first_purchase: { type: 'boolean', description: "Count only each person's first sale, enquiry or sign-up. Default false: every purchase counts, deduped by order id." },
        group: {
          type: 'string',
          enum: ['platform', 'channel', 'source'],
          description: 'platform (default): Paid Search · Google. channel: Paid Search. source: the nine sources of Traffic › Sources (Paid ads, AI tools, We couldn’t tell…), each row with its label.',
        },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read', 'reports:read'],
    mirrors: '/api/reports/attribution',
    narrowWith: ['from', 'to', 'lookback', 'goal'],
  },
  {
    name: 'cvl_conversion_paths',
    title: 'The paths buyers took',
    description:
      "The top 20 sequences of sources buyers came through before buying or getting in touch (e.g. Paid social ads · Meta ×2 > Google & other search · Google), with buyers, revenue per currency, their share of all sales, enquiries or sign-ups, and the ids of the visits they bought in (for recordings), plus how many visits and days it took. Counted from this site's own visits.",
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day of sales, enquiries or sign-ups to count, as YYYY-MM-DD. Defaults to 30 days ago.' },
        to: { type: 'string', description: 'Last day of sales, enquiries or sign-ups to count, as YYYY-MM-DD. Defaults to today.' },
        lookback: { type: 'integer', enum: [7, 14, 30, 60, 90], description: 'How many days before each sale, enquiry or sign-up a visit still counts toward it. Default 30.' },
        goal: { type: 'string', description: 'What counts: purchase (the default, the purchase stage) or any event key, e.g. form_submit, signup_joined, contact_click. A form key (form_start, form_submit, form_abandon) counts only real forms: those named Contact, Lead or Sign-up.' },
        first_purchase: { type: 'boolean', description: "Count only each person's first sale, enquiry or sign-up. Default false: every purchase counts, deduped by order id." },
        group: {
          type: 'string',
          enum: ['platform', 'channel', 'source'],
          description: 'platform (default): Paid Search · Google. channel: Paid Search. source: each step is one of the nine sources of Traffic › Sources (paid, ai_tools, unknown…).',
        },
        collapse: { type: 'boolean', description: 'Merge repeats of the same channel into one step with a count. Default true.' },
      },
    },
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['sessions:read', 'reports:read'],
    mirrors: '/api/reports/conversion-paths',
    narrowWith: ['from', 'to', 'lookback', 'goal'],
  },
  // APPENDED, NEVER SHUFFLED. CVL-388 S9: What to do — the to-dos, one to-do, and the owner's mark
  // (a preview unless the call says dry_run:false).
  ...TODO_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. CVL-388 S2: the free Check now.
  SEO_CHECK_NOW_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-388 S9-3: the owner's own to-do ("Add a to-do"), a preview unless dry_run:false.
  TODO_ADD_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-388 S3: "Not a problem" (cvl_seo_issue_on_purpose's new name).
  SEO_NOT_A_PROBLEM_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-388 draft path A2: our own writer drafts a page for a search, and its status.
  ...SEO_DRAFT_SPECS,
  // APPENDED, NEVER SHUFFLED. Owner 2026-10-20: "Record every visit", or only the ones that matter (a preview
  // unless confirm: true).
  CAPTURE_TOOL_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-388 S25: the SEO Overview.
  SEO_OVERVIEW_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-446 #3: Search Console's searches and pages.
  SEO_SEARCH_CONSOLE_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-446 O1: the SEO room's Drafts list.
  SEO_DRAFTS_LIST_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-446 #19: what a domain ranks for.
  RANKED_KEYWORDS_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-446 B3: a draft is published (its page is live).
  SEO_DRAFT_PUBLISH_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-474: the shop-journey reads (page baselines, checkout values, traffic, site search,
  // checkout health).
  ...SHOP_JOURNEY_TOOL_SPECS,
  // APPENDED, NEVER SHUFFLED. CVL-461 S49: the SEO room's Server logs.
  SEO_SERVER_LOGS_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-482 2.1: I've published on a content brief.
  SEO_BRIEF_PUBLISHED_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-482 3.4: Not for us / Later on a content brief idea.
  SEO_OPPORTUNITY_SET_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-621 #2: the sites that link to a site.
  REFERRING_DOMAINS_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-853: long-tail searches from seed searches.
  LONG_TAIL_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-878: what the owner wrote about the site (0228).
  SITE_CONTEXT_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-878 slice B: the write of it, a preview first.
  SET_SITE_CONTEXT_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-889 S6: the visits that stopped at a funnel step.
  FUNNEL_STOPPED_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-898: one page's clicks, element by element (the Heatmaps page's own read).
  CLICK_MAP_SPEC,
  // APPENDED, NEVER SHUFFLED. CVL-994 C8 S2: the workbench's reads the door did not have (breakdown, its fields, visitors, one visitor, outbound links).
  ...WORKBENCH_TOOL_SPECS,
];
