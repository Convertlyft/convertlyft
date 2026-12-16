/**
 * THE TOOL CATALOGUE — one list, assembled from the per-domain files.
 *
 * The archive kept all seventeen tools and this assembly in a single
 * 1,462-line `registry.ts`. That file could not be ported as it stood: this
 * repo caps a file at 500 lines, and a catalogue that grows by one tool per
 * ticket is the file that grows fastest. Splitting on DOMAIN rather than on
 * line count means the split survives the next ten tools — a new report tool
 * lands in `tools/data.ts` beside the ones it shares helpers with, and this
 * file gains one line.
 *
 * ORDER IS PUBLISHED. `tools/list` returns this array's order, and a client
 * that caches a list keyed on position is a client this order must not shuffle
 * under. `cvl_whoami` is first for the reason its own comment gives, and
 * `cvl_recall` sits before the tools whose answers it should be read against.
 */
import { connectionsList, installVerify, whoami, workspacesList } from './tools/core';
import { funnelsList, issueDetail, issuesList, kpi, replaysList, sessionsSummary,
  pageConversionsTool,
} from './tools/data';
import { proposalsList, recall, remember } from './tools/work';
import { deadClicks, formFriction, pageAttention, rageClicks } from './tools/friction';
import { watch } from './tools/watch';
import { pageSpeed } from './tools/speed';
import { pageContent, runCrawl, sitePages } from './tools/site';
import { crawlPage, crawlStart, crawlStatus } from './tools/crawl';
import { SEO_TOOLS } from './tools/seo';
import { SEO_ROOM_TOOLS, SITEMAP_TOOLS, seoBriefPublished, seoCheckNow, seoDrafts, seoIssueNotAProblem, seoOpportunitySet } from './tools/seo-room';
import { SEO_DRAFT_TOOLS, seoDraftPublish } from './tools/seo-draft';
import { seoOverview } from './tools/seo-overview';
import { seoSearchConsole } from './tools/seo-search-console';
import { seoServerLogs } from './tools/seo-server-logs';
import { setSiteContextTool, siteContextTool } from './tools/site-context';
import { funnelStopped } from './tools/funnel-stopped';
import { clickMap } from './tools/click-map';
import { breakdown, breakdownFields, outboundLinks, visitorTrail, visitorsList } from './tools/workbench';
import { setRecordingPathsTool } from './tools/recording-paths';
import { setCaptureTool } from './tools/capture';
import { PUBLIC_TOOLS } from './tools/public';
import { liveFeed } from './tools/live-feed';
import { ask } from './tools/ask';
import { errorBrief, errorFixShipped } from './tools/errors';
import { funnelReport, paths, replayMoment } from './tools/behaviour';
import { heatmap } from './tools/heatmap';
import { RESEARCH_TOOLS, longTailTool, rankedKeywordsTool, referringDomainsTool } from './tools/seo-research';
import { usage } from './tools/usage';
import { pageTypes } from './tools/page-types';
import { pageTypeRules, removePageTypeRule, setPageType } from './tools/page-type-writes';
import { setSiteTypeTool } from './tools/site-type';
import { forms, setFormPurposeTool } from './tools/form-purpose';
import { eventMeanings, setEventMeaningTool } from './tools/event-meaning';
import { attribution, conversionPathsTool } from './tools/attribution';
import { todoAddTool, todoDetailTool, todoMarkTool, todosList } from './tools/todos';
import { SHOP_JOURNEY_TOOLS } from './tools/shop-journey';
import type { McpTool } from './registry';
import { askEnabled } from '../../../packages/db/src/ask-switch';

export const TOOLS: readonly McpTool[] = [
  whoami,
  workspacesList,
  recall,
  kpi,
  sessionsSummary,
  funnelsList,
  issuesList,
  issueDetail,
  proposalsList,
  replaysList,
  connectionsList,
  installVerify,
  remember,
  // APPENDED, NEVER SHUFFLED — tools/list order is published. The SEO reads
  // joined 2026-08-25: free reads of stored pulls, one registration serving
  // MCP, the REST API and Ask alike.
  ...SEO_TOOLS,
  // The talk door (2026-08-25): one turn with the agent, PAT-scoped to spend.
  ask,
  // APPENDED, NEVER SHUFFLED — and this comment earned itself on 2026-08-31.
  // The friction reads first went in ahead of the SEO block, which read
  // tidily and moved the published position of seven tools that were already
  // out there. `registry-drift.test.ts` caught it. New tools go HERE, at the
  // end, whatever the reading order would prefer.
  //
  // The tracker has recorded these since CVL-336 and behavior.ts has queried
  // them correctly for just as long; nothing exposed them, so Ask answered
  // questions about clicks with JavaScript errors.
  deadClicks,
  rageClicks,
  formFriction,
  pageAttention,
  // APPENDED, NEVER SHUFFLED. What the live watcher flagged (§8, 2026-08-31),
  // and what established practice says about the page even when nothing broke
  // (D17 — the pre-flight has no authority over a recommendation).
  watch,
  liveFeed,
  // Which pages the converted sessions came from (2026-09-01). The dashboard
  // had this and Ask did not, so Ask told an owner the product could not do it.
  pageConversionsTool,
  // Speed per page (2026-09-02). web_vitals has been arriving since the tracker
  // shipped and no reading exposed it; the watcher now trips on a page getting
  // slower, so the next question has to be answerable.
  pageSpeed,
  // APPENDED, NEVER SHUFFLED. The site itself (2026-09-01): the crawl verb that
  // runs from every door, and the two readings of what the crawl found —
  // the answer to "I cannot read your live pages from here".
  runCrawl,
  sitePages,
  pageContent,
  // APPENDED, NEVER SHUFFLED. The Errors room (Task 15, spec §11 door 1 and §7.4): the brief for one
  // error, and the owner's own agent saying its fix is live. Production reaches both through the
  // archived door's catalogue bridge, whose per-call seat re-check covers the write.
  errorBrief,
  errorFixShipped,
  // APPENDED, NEVER SHUFFLED. The crawl API (2026-10-06): crawl any public site, follow it, read a page.
  crawlStart,
  crawlStatus,
  crawlPage,
  // APPENDED, NEVER SHUFFLED. The SEO room rebuild (2026-10-07): chain status, keyword detail,
  // opportunities, briefs, the agency matrix, the free writes under seo:write, two paid requests.
  ...SEO_ROOM_TOOLS,
  // APPENDED, NEVER SHUFFLED. The no-account door (Agent Surface S5): free scan, its result, agent
  // readiness from the same crawl, docs search. Production answers them with no token (public-door.ts).
  ...PUBLIC_TOOLS,
  // APPENDED, NEVER SHUFFLED. Agent Surface S8 (D11, D12): one moment of a visit, and the Funnels
  // and Paths pages' own reports.
  replayMoment,
  funnelReport,
  paths,
  // APPENDED, NEVER SHUFFLED. Agent Surface S7 (D10): one page's heatmap, as data and a picture.
  heatmap,
  // APPENDED, NEVER SHUFFLED. Agent Surface S11 (D17, D31): SEO research on any domain inside the
  // daily limit (stored, so reading again is free), and usage and budget on request.
  ...RESEARCH_TOOLS,
  usage,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT18): what each page is for, with its visits.
  pageTypes,
  // APPENDED, NEVER SHUFFLED. Owner decisions Q48/Q49: Search Console sitemaps, read and submit.
  ...SITEMAP_TOOLS,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT19): a connected app sets them — a preview unless
  // the call says dry_run:false — and reads and removes your page type rules.
  setPageType,
  pageTypeRules,
  removePageTypeRule,
  // APPENDED, NEVER SHUFFLED. Owner ruling Q51: pages to mask or skip in recordings.
  setRecordingPathsTool,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT27): a connected app sets what kind of site this is.
  setSiteTypeTool,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT25): what each form is for, and the owner's
  // correction (a preview unless the call says dry_run:false).
  forms,
  setFormPurposeTool,
  // APPENDED, NEVER SHUFFLED. Page types (epic slice PT26): what the site's own events mean, and the
  // owner's correction (a preview unless the call says dry_run:false).
  eventMeanings,
  setEventMeaningTool,
  // APPENDED, NEVER SHUFFLED. CVL-340 Story 10: multi-touch attribution and conversion paths.
  attribution,
  conversionPathsTool,
  // APPENDED, NEVER SHUFFLED. CVL-388 S9: What to do — the to-dos, one to-do, and the owner's mark
  // (a preview unless the call says dry_run:false). cvl_board_list and cvl_recommendations were retired for these (removed 16 Dec, CVL-1062).
  todosList,
  todoDetailTool,
  todoMarkTool,
  // APPENDED, NEVER SHUFFLED. CVL-388 S2: the free Check now.
  seoCheckNow,
  // APPENDED, NEVER SHUFFLED. CVL-388 S9-3: the owner's own to-do ("Add a to-do"), a preview unless dry_run:false.
  todoAddTool,
  // APPENDED, NEVER SHUFFLED. CVL-388 S3: "Not a problem".
  seoIssueNotAProblem,
  // APPENDED, NEVER SHUFFLED. CVL-388 draft path A2: our own writer drafts a page for a search, and its status.
  ...SEO_DRAFT_TOOLS,
  // APPENDED, NEVER SHUFFLED. Owner 2026-10-20: "Record every visit", or only the ones that matter.
  setCaptureTool,
  // APPENDED, NEVER SHUFFLED. CVL-388 S25: the SEO Overview.
  seoOverview,
  // APPENDED, NEVER SHUFFLED. CVL-446 #3: Search Console's searches and pages.
  seoSearchConsole,
  // APPENDED, NEVER SHUFFLED. CVL-446 O1: the SEO room's Drafts list.
  seoDrafts,
  // APPENDED, NEVER SHUFFLED. CVL-446 #19: what a domain ranks for.
  rankedKeywordsTool,
  // APPENDED, NEVER SHUFFLED. CVL-446 B3: a draft is published (its page is live).
  seoDraftPublish,
  // APPENDED, NEVER SHUFFLED. CVL-474: the shop-journey reads.
  ...SHOP_JOURNEY_TOOLS,
  // APPENDED, NEVER SHUFFLED. CVL-461 S49: the SEO room's Server logs.
  seoServerLogs,
  // APPENDED, NEVER SHUFFLED. CVL-482 2.1: I've published on a content brief.
  seoBriefPublished,
  // APPENDED, NEVER SHUFFLED. CVL-482 3.4: Not for us / Later on a content brief idea.
  seoOpportunitySet,
  // APPENDED, NEVER SHUFFLED. CVL-621 #2: the sites that link to a site.
  referringDomainsTool,
  // APPENDED, NEVER SHUFFLED. CVL-853: long-tail searches from seed searches.
  longTailTool,
  // APPENDED, NEVER SHUFFLED. CVL-878: what the owner wrote about the site (0228).
  siteContextTool,
  // APPENDED, NEVER SHUFFLED. CVL-878 slice B: the write of it, a preview first.
  setSiteContextTool,
  // APPENDED, NEVER SHUFFLED. CVL-889 S6: the visits that stopped at a funnel step (S5's read).
  funnelStopped,
  // APPENDED, NEVER SHUFFLED. CVL-898: one page's clicks, element by element (the Heatmaps page's own read).
  clickMap,
  // [removed when published: a note that named a real site or a private business detail]
  breakdown,
  breakdownFields,
  visitorsList,
  visitorTrail,
  outboundLinks,
];

/**
 * What `tools/list` shows on THIS endpoint.
 *
 * The workspace-scoped endpoint hides tools whose question its own URL already
 * answers. Filtering here rather than in the transport keeps "which tools
 * exist" and "which tools are visible" one decision.
 */
export function visibleTools(scopedWorkspaceId: string | null): readonly McpTool[] {
  const live = liveTools();
  return scopedWorkspaceId === null ? live : live.filter((tool) => !tool.hiddenWhenScoped);
}

/**
 * The tools this deployment serves at all. `cvl_ask` is Ask's door, and Ask
 * is switched off unless `CVL_ASK_ENABLED=1` (packages/db/src/ask-switch.ts):
 * off, it is neither listed nor callable here or through the archived door's
 * bridge, which reads this too. `TOOLS` keeps its published order either way.
 */
export function liveTools(): readonly McpTool[] {
  return askEnabled(process.env) ? TOOLS : TOOLS.filter((tool) => tool.name !== ask.name);
}

/**
 * A tool by name, refusing a hidden one on the endpoint that hides it.
 *
 * Hidden must mean UNREACHABLE, not merely unlisted. A tool that vanishes from
 * `tools/list` but still answers `tools/call` is a tool a stale client keeps
 * calling forever, and the list is then decoration rather than a contract.
 */
export function findTool(name: string, scopedWorkspaceId: string | null): McpTool | undefined {
  return visibleTools(scopedWorkspaceId).find((tool) => tool.name === name);
}
