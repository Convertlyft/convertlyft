import { copyFor, rendersInRoom } from './copy-table';
import { pathOf } from './labels';

/**
 * PAGES › AI AGENTS — THE WEBMCP & AGENT READINESS AREA, AS THE ROOM READS IT
 * (crawler S36–S38).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE CRAWLER COMPUTES, THE ROOM RENDERS
 * ────────────────────────────────────────────────────────────────────────────
 * The level L0–L4, the health per adopted pillar, the formula and the answer
 * to each of the research's 103 checks arrive on the crawl as the crawler
 * computed them (summary.agentReadiness, kept whole by name by the poll). The
 * epic's seam is that the room's level equals the crawler's for the same run,
 * so nothing here recomputes, re-rounds or re-ranks any of it. The numbers and
 * states are the crawler's, and so is each check's one-line description and
 * note (our own crawler's text, never the site's — and scanned for banned
 * copy by apps/web/tests/seo-agent-room.test.ts); the words for each state,
 * the level and the explainer are the room's.
 *
 * BOTH GATES STILL APPLY (S10). The crawler prices only finding types its
 * build proved. A found check whose types the copy table holds back (a
 * threshold or a judgement not yet cleared) is counted in its pillar, as the
 * site score counts its held-back fixes, and is not named: the row says it is
 * held back, and the points it cost are not attributed to it.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * EVERY STRING THE SITE WROTE IS TEXT, CAPPED
 * ────────────────────────────────────────────────────────────────────────────
 * A tool's name, description and input schema, and the address of the script
 * that registered it, are written by the crawled site — and WebMCP's own
 * specification names "tool poisoning": text aimed at whoever reads it. So
 * each one passes `siteText` (a string, bidirectional overrides and control
 * characters removed, cut at a cap) and is rendered as a React text child:
 * never as HTML, never as markdown, never as a link, and it is never put
 * into anything a model reads. The caps are SITE_TEXT_CAPS.
 */

/** How much of each site-written string the room shows. */
export const SITE_TEXT_CAPS = Object.freeze({ name: 80, description: 280, schema: 1200, script: 160 });

/** Control characters and bidirectional overrides: they can reorder or hide
 *  what a reader sees, and nothing a tool definition legitimately says needs
 *  them. Newlines and tabs stay, for a schema printed on several lines. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g;

/** Site-written text, safe to render as a text child: a string, capped. */
export function siteText(value, cap) {
  const text = String(value ?? '').replace(UNSAFE_CHARS, '');
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}

/** The schema as the site declared it, laid out on lines when it is JSON. */
function schemaText(raw) {
  if (raw == null) return null;
  let text = String(raw);
  try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* shown as declared */ }
  return siteText(text, SITE_TEXT_CAPS.schema);
}

/** The crawler's verdict codes, in the room's words. */
const VERDICTS = {
  active: 'Tools active in stock Chrome',
  inactive: 'Tools present, but not active in stock Chrome',
  'active-polyfill-only': 'Tools from a polyfill only: Chrome’s own list is empty',
  'disabled-by-policy': 'Tools switched off by the Permissions-Policy header',
  'disabled-by-origin-cluster': 'Tools switched off by the Origin-Agent-Cluster header',
  none: 'No tools',
};
const NOT_ASSESSED = {
  'not-rendered': 'not loaded in a browser',
  'browser-below-m149': 'the browser was older than Chrome 149',
  'forced-pass-unavailable': 'the second look, with WebMCP switched on, could not run',
};

function verdictWords(webmcp) {
  if (!webmcp) return 'Not assessed: this crawl recorded no WebMCP result';
  if (webmcp.verdict) {
    const words = VERDICTS[webmcp.verdict] ?? 'A result this room does not know';
    return webmcp.verdict === 'none' && webmcp.trialEnded ? `${words}: Chrome’s WebMCP trial had ended when this page was read` : words;
  }
  return `Not assessed: ${NOT_ASSESSED[webmcp.reason] ?? 'no reason recorded'}`;
}

/**
 * The page-level WebMCP keys and the finding each raises (crawler S16, S36,
 * S37: src/audit/issues.ts CHECK_TO_ISSUE), grouped the way the area shows
 * them. A tool's own findings ride on the tool and are not repeated here.
 */
const PAGE_KEYS = {
  gating: {
    webmcp_trial_token_invalid: 'webmcp-trial-token-invalid',
    webmcp_trial_token_expiring: 'webmcp-trial-token-expiring',
    webmcp_tools_disabled_by_policy: 'webmcp-tools-disabled-by-policy',
    webmcp_tools_disabled_by_origin_cluster: 'webmcp-tools-disabled-by-origin-cluster',
    webmcp_tools_on_insecure_page: 'webmcp-tools-on-insecure-page',
    webmcp_tool_form_sandboxed: 'webmcp-tool-form-sandboxed',
  },
  forms: {
    webmcp_tool_without_name: 'webmcp-tool-without-name',
    webmcp_tool_without_description: 'webmcp-tool-without-description',
    webmcp_tool_without_submit: 'webmcp-tool-without-submit',
    webmcp_tool_name_invalid: 'webmcp-tool-name-invalid',
    webmcp_tool_name_duplicate: 'webmcp-tool-name-duplicate',
    webmcp_param_without_name: 'webmcp-param-without-name',
    webmcp_required_param_without_name: 'webmcp-required-param-without-name',
    webmcp_param_without_description: 'webmcp-param-without-description',
    webmcp_tool_name_over_budget: 'webmcp-tool-name-over-budget',
    webmcp_tool_description_over_budget: 'webmcp-tool-description-over-budget',
    webmcp_param_description_over_budget: 'webmcp-param-description-over-budget',
    webmcp_tool_without_parameters: 'webmcp-tool-without-parameters',
    webmcp_declarative_tool_not_registered: 'webmcp-declarative-tool-not-registered',
  },
  safety: {
    webmcp_tool_asks_for_password: 'webmcp-tool-asks-for-password',
    webmcp_tool_hidden_param: 'webmcp-tool-hidden-param',
    webmcp_autosubmit_consequential: 'webmcp-autosubmit-consequential',
  },
  registry: {
    webmcp_too_many_tools: 'webmcp-too-many-tools',
  },
};
export const WEBMCP_PAGE_KEYS = Object.freeze(Object.assign({}, ...Object.values(PAGE_KEYS)));

/** A tool's findings that are about trust rather than quality. */
const SAFETY_IDS = new Set([
  'webmcp-tool-injection-markers', 'webmcp-consequential-tool-without-hint', 'webmcp-tool-read-only-mutating-name',
  'webmcp-tool-untrusted-content-without-hint', 'webmcp-tool-asks-for-sensitive-data', 'webmcp-tool-registered-by-third-party',
]);

/** Split ids into those both gates let the room name, and a count of the rest. */
function named(ids, crawler) {
  const shown = [];
  let held = 0;
  for (const id of ids) {
    if (copyFor(id) && rendersInRoom(id, crawler)) shown.push({ id, title: copyFor(id).title });
    else held += 1;
  }
  return { shown, held };
}

const BY = { 'first-party': 'This site', 'third-party': 'Another site' };
/** At most this many tools are listed per page; Lighthouse warns above 40. */
const TOOLS_SHOWN = 50;
/** At most this many pages are listed; the rest are counted by verdict. */
const PAGES_SHOWN = 50;

function toolView(tool, crawler, i) {
  const quality = named((tool.findings ?? []).filter((id) => !SAFETY_IDS.has(id)), crawler);
  const safety = named((tool.findings ?? []).filter((id) => SAFETY_IDS.has(id)), crawler);
  return {
    key: `${i}`,
    name: siteText(tool.name, SITE_TEXT_CAPS.name),
    kind: tool.declarative ? 'Form tool' : 'Script tool',
    registeredBy: tool.declarative ? 'This page’s own form' : BY[tool.registeredBy] ?? 'Not known',
    script: tool.registeredFrom ? siteText(tool.registeredFrom, SITE_TEXT_CAPS.script) : null,
    description: siteText(tool.description, SITE_TEXT_CAPS.description),
    schema: schemaText(tool.inputSchema),
    readOnly: tool.annotations?.readOnly === true,
    quality: quality.shown,
    safety: safety.shown,
    held: quality.held + safety.held,
    notJudged: (tool.unjudged ?? []).length,
  };
}

/**
 * Lighthouse's agent-accessibility-tree score for one page: 1 when none of its
 * 33 axe rules fails, 0 when any does, null when axe did not run. The
 * crawler's key IS that answer — proved against Lighthouse 13.5.0's own source
 * in crawler S37 — so this reads it and decides nothing.
 */
function lighthouseScore(row) {
  const fails = row?.checks?.agent_accessibility_tree_fails;
  return fails === true ? 0 : fails === false ? 1 : null;
}

/** At most this many pages scoring 0 are named; the crawler's count is whole. */
const ZERO_SHOWN = 20;

function pageView(row, crawler) {
  const webmcp = row.webmcp ?? null;
  const tools = webmcp?.tools ?? [];
  const findings = {};
  let held = 0;
  for (const [group, keys] of Object.entries(PAGE_KEYS)) {
    const ids = Object.entries(keys).filter(([key]) => row.checks?.[key] === true).map(([, id]) => id);
    const n = named(ids, crawler);
    findings[group] = n.shown;
    held += n.held;
  }
  // Every finding on the page: its own, and each tool's (a tool past the
  // listed fifty still counts — it is a finding whether or not it is listed).
  const toolFindings = tools.reduce((n, t) => n + (t.findings ?? []).length, 0);
  return {
    url: String(row.url ?? ''),
    path: siteText(pathOf(String(row.url ?? '')), SITE_TEXT_CAPS.script),
    verdict: webmcp?.verdict ?? null,
    verdictWords: verdictWords(webmcp),
    lighthouse: lighthouseScore(row),
    findings,
    held,
    findingCount: Object.values(findings).reduce((n, list) => n + list.length, 0) + held + toolFindings,
    tools: tools.slice(0, TOOLS_SHOWN).map((t, i) => toolView(t, crawler, i)),
    moreTools: Math.max(0, tools.length - TOOLS_SHOWN),
    overflowed: webmcp?.toolsOverflowed === true,
  };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The WebMCP section: the verdict on every page, and each page with tools or findings. */
function webmcpView(rows, crawler) {
  const docs = rows.filter(isDocument);
  const counts = new Map();
  for (const r of docs) {
    const words = verdictWords(r.webmcp ?? null);
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  const summary = [...counts].map(([words, n]) => (words.startsWith('Not assessed: ')
    ? `Not assessed on ${plural(n, 'page', 'pages')}: ${words.slice('Not assessed: '.length)}`
    : `${words} on ${plural(n, 'page', 'pages')}`)).join(' · ');
  const listed = docs.map((r) => pageView(r, crawler))
    .filter((p) => p.tools.length > 0 || p.findingCount > 0 || (p.verdict && p.verdict !== 'none'))
    .sort((a, b) => b.findingCount - a.findingCount || b.tools.length - a.tools.length || a.url.localeCompare(b.url));
  return { summary, pages: listed.slice(0, PAGES_SHOWN), morePages: Math.max(0, listed.length - PAGES_SHOWN) };
}

/**
 * The assessment with the copy gate applied: a found check is `held` when it
 * raised finding types and the room may name none of them, and each pillar's
 * deductions are split into the checks it may name and the points it may not.
 * Nothing is recomputed: the score stays the crawler's.
 */
function gated(assessment, crawler) {
  const held = (c) => c.state === 'found' && (c.issueIds ?? []).length > 0
    && !(c.issueIds ?? []).some((id) => copyFor(id) && rendersInRoom(id, crawler));
  const sections = (assessment.sections ?? []).map((s) => ({ ...s, checks: s.checks.map((c) => ({ ...c, held: held(c) })) }));
  const byId = new Map(sections.flatMap((s) => s.checks).map((c) => [c.id, c]));
  const pillars = (assessment.pillars ?? []).map((p) => {
    const named = (p.deductions ?? []).filter((d) => !byId.get(d.id)?.held);
    return { ...p, named: named.map((d) => d.id), heldDeductions: (p.deductions ?? []).length - named.length };
  });
  return { ...assessment, sections, pillars };
}

/** The renderer versions the pages were measured with, as stored on them. */
function renderers(rows) {
  return [...new Set(rows.map((r) => r?.webmcp?.browser).filter((b) => typeof b === 'string' && b))].sort();
}

/**
 * THE CRAWLER'S DOCUMENT RULE (agent-readiness-rollup.ts isRolledUpDocument):
 * a row with a parsed document that is not a 4xx. The crawler's counts — the
 * pages Lighthouse's check scored, the verdicts — are over exactly these, so
 * the room lists over the same rows, or a 404 with a body would make the
 * names below a count disagree with the count.
 */
function isDocument(r) {
  const s = r?.statusCode;
  return r?.bodyAudited !== false && !(typeof s === 'number' && s >= 400 && s < 500);
}

/**
 * The area for one crawl (`latest` off the room's audit read): the header,
 * WebMCP and Agent readiness. `state` is 'none' with no crawl, 'running' while
 * one runs, 'failed' when the newest one could not measure the site.
 */
export function agentRoom(crawl) {
  if (!crawl || crawl.status !== 'done' || !Array.isArray(crawl.pages)) {
    const state = crawl?.status === 'posted' ? 'running' : crawl?.status === 'failed' ? 'failed' : 'none';
    return { state, header: null, webmcp: null, readiness: null };
  }
  const summary = crawl.summary ?? {};
  const stored = summary.agentReadiness;
  const assessment = stored?.assessment ?? null;
  const zero = crawl.pages.filter((r) => isDocument(r) && lighthouseScore(r) === 0)
    .map((r) => siteText(pathOf(String(r.url ?? '')), SITE_TEXT_CAPS.script));
  return {
    state: 'ready',
    header: {
      spec: assessment?.pin ? { revision: assessment.pin.specRevision, date: assessment.pin.specRevisionDate } : null,
      trial: assessment?.pin?.originTrial ?? null,
      renderers: renderers(crawl.pages),
      crawledOn: typeof crawl.finishedAt === 'string' ? crawl.finishedAt.slice(0, 10) : null,
    },
    webmcp: webmcpView(crawl.pages, summary.crawler ?? null),
    readiness: assessment
      ? {
        ...gated(assessment, summary.crawler ?? null),
        reason: null,
        // CVL-461 S17: when the site's probes were sent, and whether an earlier crawl's answer was reused (absent: not recorded).
        checkedAt: typeof stored?.checkedAt === 'string' ? stored.checkedAt : null,
        reused: stored?.reused === true,
        // The pages the agent-accessibility-tree check scores 0, by name, read
        // off the same keys the crawler counted.
        scoringZero: zero.slice(0, ZERO_SHOWN),
        moreScoringZero: Math.max(0, zero.length - ZERO_SHOWN),
      }
      : { reason: stored === undefined ? 'before' : (stored?.reason ?? 'no-assessment') },
  };
}
