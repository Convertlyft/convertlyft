import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import { visuallyHidden } from '@mui/utils';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { Pill, StateCard } from '../../kit';
import { fmtNum } from '../../format';
import { ActionButton } from '../../action';
import { copyFor, issueTitle } from '../../../copy-table';
import { fixFirstSort, roomClass, samplePages } from '../../../../../../../../packages/db/src/fix-first-order';
import { isOpenIssue, openCounts } from './open-counts';
import { laneOf } from '../../../../../../seo-audit-noise.mjs';
import { layoutLine } from '../../../../../../seo-layout-items.mjs';
import { countLine, expectedNote, filterByType, groupIssuesByType, issuesWithTypes } from '../../../issue-page-types';
import { severityCounts } from '../../../issue-severity.js';

export { severityCounts }; // pp972: one count, shared with the SEO dashboard (issue-severity.js)

/**
 * Site audit's issue list and its count tiles, moved unchanged out of SiteAudit.jsx (CVL-602, with MCP Traffic's OK)
 * so CrawlReport (the SEO reports and the free scan's server-rendered result) imports them without the screen's
 * room reads. SiteAudit.jsx imports and re-exports them.
 */
// The crawler stores critical / warning / notice / info; older runs said error.
const SEVERITIES = [['critical', 'Critical'], ['error', 'Error'], ['warning', 'Warning'], ['info', 'Info']];
const severityOf = (i) => (SEVERITIES.some(([s]) => s === i.severity) ? i.severity : 'info');
// CVL-461 S13 (seo_shared_order): a listed issue in the one fix-first order's terms (fix-first-order.ts); within a
// severity or lane group, technical checks last, then what the defect blocks, then reach.
export const fixFirstKeys = (i) => ({
  id: String(i.issueId ?? ''), severity: severityOf(i), pageCount: Number(i.shown ?? 0), pages: samplePages(i.samples),
  impactClass: typeof i.impactClass === 'string' ? roomClass(i.impactClass) : copyFor(String(i.issueId ?? ''))?.impactClass ?? null,
  // CVL-461 S14 (seo_stake_rank): what its pages earned in 28 days, when the read carries it (seo-stake.mjs).
  stake: i.stake ?? null,
});

/** While page types are still being read, a count is held, never shown and then changed. */
const HeldCount = () => (
  <Box component="span" sx={{ display: 'inline-block', width: 64 }}>
    <Skeleton aria-hidden height="1.2em" />
    <Box component="span" sx={visuallyHidden}>Counting</Box>
  </Box>
);

/**
 * The Issues and Health tiles. `held` while the first page type read is out (the list is held
 * too): a finding expected on every page it is on is not an issue, and that is not known yet.
 */
export function countTiles(typedIssues, held = false) {
  // The caption's line is kept too (a placeholder of its height), so the strip does not grow when the counts arrive.
  const line = <Skeleton aria-hidden width={96} height="1.4em" />;
  if (held) return [{ label: 'Issues', value: <HeldCount />, caption: line }, { label: 'Health', value: <HeldCount />, caption: line }];
  const sev = severityCounts(typedIssues);
  return [
    { label: 'Issues', value: fmtNum(openCounts(typedIssues).issues), caption: `⚠ ${plural(sev.warning, 'warning')} · ${fmtNum(sev.info)} info` },
    { label: 'Health', value: `${fmtNum(sev.error)} critical`, caption: plural(sev.warning, 'warning') },
  ];
}

const plural = (n, word) => `${fmtNum(n)} ${n === 1 ? word : `${word}s`}`;
const pagesWord = (n) => plural(n, 'page');

// CVL-388 S3 (plan "4 · Site check"): who acts, the default grouping. One line each on what it means.
const LANES = [
  ['you_fix', 'You fix it', 'Words and links you can change yourself in your site editor.'],
  ['developer', 'Your developer', 'Changes to templates, code or settings. Copy the fix for whoever builds your site.'],
  ['not_a_problem', 'Not a problem', 'Notes about the check itself, or pages meant to be this way. Nothing to fix.'],
];
const SEV_RANK = { critical: 0, error: 1, warning: 2, info: 3 };

const headSx = { px: 2, height: 32, lineHeight: '32px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.4, color: 'text.secondary', bgcolor: 'action.hover' };

const SEVERITY_WORDS = { critical: 'Critical', error: 'Error' };

/**
 * One finding: its title, and how many pages (on the right; on a phone, on its own line under the
 * title, so the title is never cut to make room). `note` is the quiet line of an expected finding;
 * `flag` marks a critical or error finding where no severity heading above says so (by page type).
 */
function IssueRow({ issue, right, note = null, flag = false, onOpen }) {
  const loud = flag && SEVERITY_WORDS[issue.severity];
  return (
    <Box role="listitem" tabIndex={0} onClick={() => onOpen(issue)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(issue); }}
      sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', sm: 'minmax(0, 1fr) auto auto' }, columnGap: 1, alignItems: 'center', px: 2, minHeight: { xs: 44, sm: 36 }, /* CVL-482 3.6: a row is a tap target */ py: { xs: 0.75, sm: note ? 0.75 : 0 }, fontSize: 13, cursor: 'pointer', borderBottom: '1px solid', borderColor: 'divider', '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } }}>
      <Box sx={{ minWidth: 0, gridColumn: 1, gridRow: 1 }}>
        <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: { xs: 'normal', sm: 'nowrap' } }}>{loud ? <Pill tone="error">{loud}</Pill> : null}{issueTitle(issue)}</Box>
        {note ? <Box sx={{ fontSize: 12, color: 'text.secondary' }}>{note}</Box> : null}
      </Box>
      {right ? <Box sx={{ gridColumn: { xs: 1, sm: 2 }, gridRow: { xs: 2, sm: 1 }, color: 'text.secondary', fontVariantNumeric: 'tabular-nums', ml: { xs: 0, sm: 2 }, whiteSpace: 'nowrap' }}>{right}</Box> : null}
      <Box aria-hidden sx={{ gridColumn: { xs: 2, sm: 3 }, gridRow: { xs: right ? '1 / span 2' : 1, sm: 1 }, pl: 1 }}>›</Box>
    </Box>
  );
}
IssueRow.propTypes = { issue: PropTypes.object.isRequired, right: PropTypes.node, note: PropTypes.node, flag: PropTypes.bool, onOpen: PropTypes.func.isRequired };

const expectedRow = (issue, onOpen) => (
  <IssueRow key={`expected-${issue.issueId ?? issue.title}`} issue={issue} right={pagesWord(issue.expectedCount)} note={expectedNote(issue.expected.map((e) => e.type))} onOpen={onOpen} />
);

/**
 * Issues grouped under Critical n / Error n / Warning n / Info n header rows, or by page type
 * (PT21); a row opens its detail. `byIssue` (GET /seo/audit/issue-types) moves a noindex on a
 * trusted cart, checkout or thank-you page into a quiet Expected group; `type` keeps the findings
 * on one page type, counted for it ("12 Product pages").
 */
export function IssueList({ issues, onOpen, byIssue = null, group = 'severity', type = '', marked = [], onUnmark = null, pages = null, layouts = null, sharedOrder = false }) {
  // CVL-461 S12 (seo_layout_items): a template-wide finding says it is one fix in its layout.
  const layoutNote = (i) => (layouts?.get(i.issueId) ? layoutLine(layouts.get(i.issueId), type ? i.shown : i.shown ?? i.pageCount) : null);
  // pp972: a crawl that read no pages checked nothing; it never says every check passed.
  if (issues.length === 0 && marked.length === 0 && pages === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="This crawl read no pages" text="So it checked nothing. The site may have turned the crawler away, or the address did not answer. Check the address in Crawl settings and run the crawl again." /></Box>;
  if (issues.length === 0 && marked.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="This crawl found no issues" text="Every check that ran passed on the pages read." /></Box>;
  const typed = issuesWithTypes(issues, byIssue);
  if (group === 'type') {
    const groups = groupIssuesByType(typed)
      .map((g) => (g.key === 'expected' && type ? { ...g, rows: g.rows.filter((r) => r.issue.expected.some((e) => e.type === type)) } : g))
      .filter((g) => g.rows.length > 0 && (!type || g.key === type || g.key === 'expected'));
    return (
      <Box role="list" aria-label="Issues by page type">
        {groups.map((g) => (
          <React.Fragment key={g.key}>
            <Typography component="div" sx={headSx}>{g.name} {g.rows.length}</Typography>
            {g.rows.map(({ issue, count }) => (g.key === 'expected' ? expectedRow(issue, onOpen) : (
              <IssueRow key={`${g.key}-${issue.issueId ?? issue.title}`} issue={issue} flag right={g.key === 'site' ? null : countLine(g.key, count)} onOpen={onOpen} />
            )))}
          </React.Fragment>
        ))}
      </Box>
    );
  }
  const list = type ? filterByType(typed, type) : typed;
  const expected = list.filter((i) => i.expectedCount > 0);
  if (group === 'lane') {
    // An issue the owner marked Not a problem sits in that group, with Undo.
    const open = list.filter(isOpenIssue);
    return (
      <Box role="list" aria-label="Issues by who fixes them">
        {LANES.map(([lane, label, line]) => {
          const inLane = open.filter((i) => laneOf(i.issueId) === lane);
          const rows = sharedOrder ? fixFirstSort(inLane, fixFirstKeys) : inLane.sort((a, b) => (SEV_RANK[severityOf(a)] - SEV_RANK[severityOf(b)]) || (b.shown ?? 0) - (a.shown ?? 0));
          const own = lane === 'not_a_problem' ? marked : [];
          if (rows.length + own.length === 0) return null;
          return (
            <Box key={lane} data-lane-rows={lane}>
              <Typography component="div" data-lane={lane} sx={headSx}>{label} {rows.length + own.length}</Typography>
              <Typography variant="body2" sx={{ px: 2, py: 0.5, color: 'text.secondary' }}>{line}</Typography>
              {rows.map((i) => <IssueRow key={i.issueId ?? i.title} issue={i} flag={lane !== 'not_a_problem'} right={type ? countLine(type, i.shown) : pagesWord(i.shown)} note={layoutNote(i)} onOpen={onOpen} />)}
              {own.map((i) => (
                <Stack key={`marked-${i.issueId}`} direction="row" sx={{ alignItems: 'center', minHeight: 40, px: 2 }}>
                  <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0, color: 'text.secondary' }}>{issueTitle(i)} · you marked it</Typography>
                  {onUnmark ? <ActionButton kind="instant" variant="text" label="Undo" run={() => onUnmark(i)} /> : null}
                </Stack>
              ))}
            </Box>
          );
        })}
        {expected.length ? (
          <>
            <Typography component="div" sx={headSx}>Expected {expected.length}</Typography>
            {expected.map((i) => expectedRow(i, onOpen))}
          </>
        ) : null}
      </Box>
    );
  }
  if (list.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="No issues on pages of this type" text="Pick another page type, or All page types." /></Box>;
  return (
    <Box role="list" aria-label="Issues by severity">
      {SEVERITIES.map(([sev, label]) => {
        const inSev = list.filter((i) => severityOf(i) === sev && !(i.shown === 0 && i.expectedCount > 0));
        const rows = sharedOrder ? fixFirstSort(inSev, fixFirstKeys) : inSev.sort((a, b) => b.shown - a.shown);
        if (rows.length === 0) return null;
        return (
          <React.Fragment key={sev}>
            <Typography component="div" sx={headSx}>{label} {rows.length}</Typography>
            {rows.map((i) => <IssueRow key={i.issueId ?? i.title} issue={i} right={type ? countLine(type, i.shown) : pagesWord(i.shown)} note={layoutNote(i)} onOpen={onOpen} />)}
          </React.Fragment>
        );
      })}
      {expected.length ? (
        <>
          <Typography component="div" sx={headSx}>Expected {expected.length}</Typography>
          {expected.map((i) => expectedRow(i, onOpen))}
        </>
      ) : null}
    </Box>
  );
}
IssueList.propTypes = { issues: PropTypes.array.isRequired, onOpen: PropTypes.func.isRequired, byIssue: PropTypes.object, group: PropTypes.string, type: PropTypes.string, marked: PropTypes.array, onUnmark: PropTypes.func, pages: PropTypes.number, layouts: PropTypes.object, sharedOrder: PropTypes.bool };
