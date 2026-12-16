import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { LiveState } from '../internals/useLiveJson';
import { useSeoJson } from './seoApi';
import { agentRoom } from './agent-room';
import { useAuditRows } from './audit-rows';
import { auditRunShown } from './room/screens/audit/run-shown';
import {
  FINDING_GROUP_LABELS, NEVER_CALL_TOOLS, heldFindingsLine, renderersLine, specLine, trialLine,
} from './agent-words';
import SeoAgentReadiness from './SeoAgentReadiness';

/**
 * PAGES › AI AGENTS — WEBMCP AND AGENT READINESS (crawler S36–S38).
 *
 * Two named sections under one header. WEBMCP: the verdict on every page,
 * and each page with tools — each tool by name, with its input schema and
 * the crawler's quality and safety findings on it — and its form-tool and
 * gating findings. AGENT READINESS: the level, the health per adopted pillar
 * and all 103 checks (SeoAgentReadiness.jsx).
 *
 * THE HEADER STATES ITS LIMITS, from what the crawl stored and nothing else:
 * the WebMCP spec revision and Chrome's origin-trial window the crawler judged
 * against, the browser version stored with each page, and that we never call
 * a tool. A value the crawl did not store says so.
 *
 * Every name, description, schema and script address below was written by the
 * crawled site. agent-room.js caps each one and this file renders it only as a
 * text child: never as HTML, a link or markdown.
 */

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const MONO = { fontFamily: 'fontFamilyMono' };

function Header({ header }) {
  const { spec, trial, renderers, crawledOn } = header;
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" component="h2">WebMCP and agent readiness</Typography>
        <Stack spacing={0.5} sx={{ mt: 1 }}>
          <Typography variant="body2">{NEVER_CALL_TOOLS}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{specLine(spec)}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{renderersLine(renderers)}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{trialLine(trial)}</Typography>
          {crawledOn ? (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>{`From the crawl finished on ${crawledOn}.`}</Typography>
          ) : null}
        </Stack>
      </CardContent>
    </Card>
  );
}
Header.propTypes = { header: PropTypes.object.isRequired };

function Findings({ label, list }) {
  if (!list?.length) return null;
  return (
    <Box>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{label}</Typography>
      <Stack component="ul" spacing={0.25} sx={{ m: 0, pl: 2.5 }}>
        {list.map((f) => <Typography key={f.id} component="li" variant="body2">{f.title}</Typography>)}
      </Stack>
    </Box>
  );
}
Findings.propTypes = { label: PropTypes.string.isRequired, list: PropTypes.array };

function Tool({ tool }) {
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
        <Typography variant="subtitle2" component="h3" sx={{ ...MONO, wordBreak: 'break-all' }}>{tool.name}</Typography>
        <Chip size="small" variant="outlined" label={tool.kind} />
        <Chip size="small" variant="outlined" label={`Registered by: ${tool.registeredBy}`} />
        {tool.readOnly ? <Chip size="small" variant="outlined" label="Marked read-only" /> : null}
      </Stack>
      {tool.script ? (
        <Typography variant="caption" component="p" sx={{ ...MONO, color: 'text.secondary', wordBreak: 'break-all' }}>
          {`Script: ${tool.script}`}
        </Typography>
      ) : null}
      <Typography variant="body2" sx={{ mt: 0.5 }}>{tool.description || 'No description.'}</Typography>
      {tool.schema ? (
        <Box
          component="pre"
          tabIndex={0}
          role="region"
          aria-label={`Input schema of ${tool.name}`}
          sx={{ ...MONO, m: 0, mt: 0.75, p: 1, fontSize: 12, maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', bgcolor: 'action.hover', borderRadius: 1 }}
        >
          {tool.schema}
        </Box>
      ) : (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>No input schema declared.</Typography>
      )}
      <Stack spacing={0.5} sx={{ mt: 0.75 }}>
        <Findings label="Quality" list={tool.quality} />
        <Findings label="Safety" list={tool.safety} />
        {tool.held ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{heldFindingsLine(tool.held, 'tool')}</Typography>
        ) : null}
        {tool.notJudged ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {`${plural(tool.notJudged, 'check', 'checks')} could not judge this tool: the browser did not report what they read.`}
          </Typography>
        ) : null}
      </Stack>
    </Box>
  );
}
Tool.propTypes = { tool: PropTypes.object.isRequired };

function Page({ page }) {
  return (
    <Accordion variant="outlined" disableGutters>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexGrow: 1, pr: 2, flexWrap: 'wrap', rowGap: 0.5 }}>
          <Typography variant="body2" sx={{ ...MONO, flexGrow: 1, wordBreak: 'break-all' }}>{page.path}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {`${page.verdictWords} · ${plural(page.tools.length + page.moreTools, 'tool', 'tools')} · ${plural(page.findingCount, 'finding', 'findings')}`}
          </Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={1.5}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {page.lighthouse === null
              ? 'The agent-accessibility-tree check did not run on this page: it needs the page loaded in a browser.'
              : `The agent-accessibility-tree check (Lighthouse’s audit of that name, its 33 rules) on this page: score ${page.lighthouse}.`}
          </Typography>
          {Object.entries(FINDING_GROUP_LABELS).map(([group, label]) => (
            <Findings key={group} label={label} list={page.findings[group]} />
          ))}
          {page.held ? (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>{heldFindingsLine(page.held, 'page')}</Typography>
          ) : null}
          {page.overflowed ? (
            <Typography variant="body2">This page registered more tools than the crawler holds, so the list below is partial.</Typography>
          ) : null}
          {page.tools.map((tool) => <Tool key={tool.key} tool={tool} />)}
          {page.moreTools ? (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {`${plural(page.moreTools, 'more tool', 'more tools')} on this page not listed.`}
            </Typography>
          ) : null}
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}
Page.propTypes = { page: PropTypes.object.isRequired };

function Webmcp({ webmcp }) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="webmcp-title">
      <CardContent>
        <Typography id="webmcp-title" variant="h6" component="h2">WebMCP</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }} data-evidence="webmcp-verdicts">
          {webmcp.summary || 'No page of this crawl carries a WebMCP result.'}
        </Typography>
        {webmcp.pages.length ? (
          <Stack spacing={1} sx={{ mt: 1.5 }}>
            {webmcp.pages.map((page) => <Page key={page.url} page={page} />)}
          </Stack>
        ) : (
          <Typography variant="body2" sx={{ mt: 1 }} data-empty-reason="no-tools">
            No page of this crawl has tools or tool issues to list.
          </Typography>
        )}
        {webmcp.morePages ? (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
            {`${plural(webmcp.morePages, 'more page', 'more pages')} with tools or issues not listed.`}
          </Typography>
        ) : null}
      </CardContent>
    </Card>
  );
}
Webmcp.propTypes = { webmcp: PropTypes.object.isRequired };

/**
 * THE ONE LINE ON TOP (seo-pages mockup, "AI AGENTS").
 *
 * What the crawl in view can say about AI agents and the site's pages, read
 * off each page's own WebMCP record (`row.webmcp`, written by the crawler):
 *
 *   a string `verdict`      the page was opened in a browser and judged;
 *                           'none' is "no tools", anything else carries tools
 *   `verdict: null` with
 *   `reason: 'not-rendered'` the page was read as sent, without a browser, so
 *                           the check could not look
 *   another `reason`        the check could not look for that reason
 *   no `webmcp` at all      this crawl recorded no WebMCP check on the page
 *
 * Counted over the crawler's documents only — the same rule agent-room.js
 * applies (agent-readiness-rollup.ts isRolledUpDocument): a row with a parsed
 * document that is not a 4xx. A redirect row is not a page anybody reads.
 *
 * A page the check could not look at is never counted as "no tools": that is
 * the one sentence this line exists not to say.
 */

const count = (n) => Number(n).toLocaleString('en-US');
const were = (n) => (n === 1 ? 'was' : 'were');

function isDocument(r) {
  const s = r?.statusCode;
  return r?.bodyAudited !== false && !(typeof s === 'number' && s >= 400 && s < 500);
}

/**
 * @param {any} crawl the crawl in view (the room's audit read: status, summary, pages)
 * @returns {string | null} null when there is no finished crawl with pages
 */
export function agentsSummary(crawl) {
  if (!crawl || crawl.status !== 'done' || !Array.isArray(crawl.pages)) return null;
  const docs = crawl.pages.filter(isDocument);
  const n = docs.length;
  const judged = docs.filter((r) => typeof r?.webmcp?.verdict === 'string');
  const withTools = judged.filter((r) => r.webmcp.verdict !== 'none').length;
  const asSent = docs.filter((r) => r?.webmcp && typeof r.webmcp.verdict !== 'string' && r.webmcp.reason === 'not-rendered').length;
  const otherReason = docs.filter((r) => r?.webmcp && typeof r.webmcp.verdict !== 'string' && r.webmcp.reason !== 'not-rendered').length;
  const noRecord = docs.filter((r) => !r?.webmcp).length;
  const noReadiness = !crawl.summary?.agentReadiness?.assessment;
  const tail = noReadiness ? ' This crawl did not store an agent-readiness result.' : '';

  if (n === 0) return `This crawl read no pages, so nothing was checked for AI agents.${tail}`;
  if (noRecord === n) {
    return `This crawl recorded no WebMCP check on any of its ${count(n)} pages, so whether they offer tools to AI agents was not checked.${tail}`;
  }
  const r = judged.length;
  if (r === 0) {
    return `Of the ${count(n)} pages this crawl read, none was opened in a browser, so none was checked for tools for AI agents.${tail}`;
  }
  const tools = withTools === 0
    ? (r === 1 ? 'it offers no tools to AI agents' : 'none of them offers tools to AI agents')
    : `${count(withTools)} of them ${withTools === 1 ? 'has' : 'have'} tools for AI agents`;
  let line = `Of the ${count(n)} pages this crawl read, ${count(r)} ${were(r)} opened in a browser and ${tools}.`;
  const rest = n - r;
  if (rest > 0) {
    if (asSent === rest) {
      line += ` The other ${count(rest)} ${were(rest)} read as sent, so ${rest === 1 ? 'it was' : 'they were'} not checked.`;
    } else {
      const parts = [
        asSent > 0 ? `${count(asSent)} read as sent` : null,
        otherReason > 0 ? `${count(otherReason)} for another reason the crawl recorded` : null,
        noRecord > 0 ? `${count(noRecord)} with no WebMCP record` : null,
      ].filter(Boolean);
      line += ` The other ${count(rest)} ${were(rest)} not checked: ${parts.join(', ')}.`;
    }
  }
  return `${line}${tail}`;
}

/** Why there is nothing to show, in each state the newest crawl can be in. */
const EMPTY = {
  running: {
    reason: 'crawl-running',
    words: 'A crawl of this site is running. What agents can reach, read and use on it appears here when it finishes.',
  },
  // The Findings view calls the same crawl "Could not measure": a failed crawl
  // is not "no crawl", and nothing here is a result.
  failed: {
    reason: 'crawl-failed',
    words: 'The newest crawl of this site could not measure it, so nothing is shown here. That is not a clean result. Crawl it again from SEO › Site audit (Run crawl now).',
  },
  none: {
    reason: 'no-crawl',
    words: 'This site has no finished crawl, so there is nothing to show. Crawl it from SEO › Site audit (Run crawl now) and what agents can reach, read and use on it appears here.',
  },
};

/** The area for one crawl. Pure: the props are the room's audit read. */
export function AgentRoom({ crawl, ws = '' }) {
  const view = agentRoom(crawl);
  if (view.state !== 'ready') {
    return (
      <Card variant="outlined">
        <CardContent>
          <Typography variant="h6" component="h2">WebMCP and agent readiness</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }} data-empty-reason={EMPTY[view.state]?.reason ?? 'no-crawl'}>
            {(EMPTY[view.state] ?? EMPTY.none).words}
          </Typography>
        </CardContent>
      </Card>
    );
  }
  const summary = agentsSummary(crawl);
  return (
    <Stack spacing={2}>
      {/* The whole area in one sentence, from the crawl's per-page verdicts. */}
      {summary ? (
        <Typography variant="body2" data-evidence="agents-summary">{summary}</Typography>
      ) : null}
      <Header header={view.header} />
      <Webmcp webmcp={view.webmcp} />
      <SeoAgentReadiness readiness={view.readiness} ws={ws} />
    </Stack>
  );
}
AgentRoom.propTypes = { crawl: PropTypes.object, ws: PropTypes.string };

export default function SeoAgentsSection({ ws, tick }) {
  const { data, error } = useSeoJson('audit', ws, tick);
  // CVL-388 S3: the latest full crawl says what agents can do with the site, as every audit reader reads it.
  const crawl = data ? auditRunShown(data).shown : null;
  // S50 — a crawl whose rows stay on the crawler carries no `pages`: they are
  // read from the room's rows door, as Findings reads them. Without this the
  // room said "no finished crawl" about a finished one.
  const rows = useAuditRows(ws, crawl ?? null);
  if (error || !data) return <LiveState error={error} loading={!data} what="the SEO pages need" shape="section" />;
  if (rows.state === 'loading') return <LiveState error={false} loading what="this crawl’s pages" shape="section" />;
  return <AgentRoom ws={ws} crawl={crawl && rows.state === 'ready' ? { ...crawl, pages: rows.rows } : crawl ?? null} />;
}

SeoAgentsSection.propTypes = {
  ws: PropTypes.string.isRequired,
  tick: PropTypes.number.isRequired,
};
