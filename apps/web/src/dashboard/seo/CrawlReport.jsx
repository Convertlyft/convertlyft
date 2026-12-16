import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ContentCard, StatStrip } from './room/kit';
import { fmtNum } from './room/format';
import { IssueList, countTiles } from './room/screens/audit/issue-list';
import IssueDrawer from './room/screens/audit/IssueDrawer';
import { issuesWithTypes } from './issue-page-types';
import SeoScoreCard from './SeoScoreCard';
import { issueTitle } from './copy-table';
import { filterIssues, filterOptions } from './report-filters';
import { visuallyHidden } from '@mui/utils';
import { PRICING, SCAN_SO_FAR, SEO_REPORTS as W } from '../../../../../packages/db/src/owner-words';

/**
 * CVL-616 — ONE CRAWL OF ANY SITE, IN THE SEO ROOM'S OWN PIECES: the score card (crawler S21), the counts the Site
 * audit's strip shows, its issue list by severity, and its issue drawer (why it matters, how to fix, the pages),
 * [removed when published: a note that named a real site or a private business detail]
 * (apps/web/seo-native-summary.mjs), so it renders from what was kept, never from a live crawler read.
 *
 * SEO reports open a report in it (SeoReportsGrid.jsx); the free scan's result (CVL-602) renders it too. `pages`,
 * when given, is the Pages tab's body; without it there is one list and no tabs.
 */
const NOOP = () => {};
const NONE = { severity: null, category: null, page: null };

/** CVL-602 slice 2: the to-dos' filters, severity and the crawler's categories as chips with counts, and the page. */
function Filters({ options, total, value, onChange }) {
  const chip = (key, label, pressed, choose) => (
    <Chip key={key} label={label} clickable aria-pressed={pressed} color={pressed ? 'primary' : 'default'} variant={pressed ? 'filled' : 'outlined'}
      onClick={choose} sx={{ minHeight: 44, '& .MuiChip-label': { px: 1.5 } }} />
  );
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <Box role="group" aria-label={W.filterLabel} sx={{ px: 2, py: 1.5, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      {chip('all', `${W.filterAll} ${fmtNum(total)}`, !value.severity && !value.category, () => set({ severity: null, category: null }))}
      {options.severity.map((o) => chip(`s-${o.key}`, `${o.label} ${fmtNum(o.n)}`, value.severity === o.key, () => set({ severity: value.severity === o.key ? null : o.key })))}
      {options.category.map((o) => chip(`c-${o.key}`, `${o.label} ${fmtNum(o.n)}`, value.category === o.key, () => set({ category: value.category === o.key ? null : o.key })))}
      {options.page.length ? (
        <Box sx={{ flexBasis: '100%' }}>
          <TextField select size="small" label={W.filterPage} value={value.page ?? ''} onChange={(e) => set({ page: e.target.value || null })}
            slotProps={{ select: { native: true }, inputLabel: { shrink: true } }} sx={{ minWidth: 0, width: { xs: '100%', sm: 360 } }}
            helperText={options.pagesAreExamples ? W.filterExamples : undefined}>
            <option value="">{W.filterAllPages}</option>
            {options.page.map((o) => <option key={o.key} value={o.key}>{o.key.replace(/^https?:\/\/[^/]+/, '') || '/'}</option>)}
          </TextField>
        </Box>
      ) : null}
    </Box>
  );
}
Filters.propTypes = { options: PropTypes.object.isRequired, total: PropTypes.number.isRequired, value: PropTypes.object.isRequired, onChange: PropTypes.func.isRequired };

/** CVL-604: how far a running free scan got, over its report; a screen reader hears the throttled copy only. */
function SoFar({ label, announce }) {
  return (
    <>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>{label}</Typography>
      <Box component="p" aria-live="polite" sx={visuallyHidden}>{announce}</Box>
    </>
  );
}
SoFar.propTypes = { label: PropTypes.string.isRequired, announce: PropTypes.string.isRequired };

export default function CrawlReport({ summary, pagesCrawled = null, pages = null, fullAudit = null, soFar = null, scoreFirst = false }) {
  const [tab, setTab] = React.useState('issues');
  const [open, setOpen] = React.useState(null);
  const [filter, setFilter] = React.useState(NONE);
  // Another report in the same place starts unfiltered (a page filter from the last one may name no page of this one).
  React.useEffect(() => setFilter(NONE), [summary]);
  const issues = Array.isArray(summary?.issues) ? summary.issues : [];
  const options = React.useMemo(() => filterOptions(issues), [issues]);
  const kept = filterIssues(issues, filter);
  const read = summary?.documents ?? pagesCrawled;
  // Copy for your developer: the issue, how to fix it and its pages, as Site audit's copy (its sample pages).
  const copy = async (issue, how) => {
    const urls = (issue.samples ?? []).map((u) => (typeof u === 'string' ? u : u?.url)).filter(Boolean);
    try {
      await navigator.clipboard.writeText([issueTitle(issue), '', how ?? issue.fix ?? '', '', ...urls].join('\n'));
      return true;
    } catch {
      return false;
    }
  };
  // CVL-604 (SEO v2 Lead): while a free scan runs, its line counts fetched pages; "Pages scanned" (audited) waits for done.
  const tiles = <StatStrip tiles={[...(soFar ? [] : [{ label: PRICING.pagesScanned, value: fmtNum(read) }]), ...countTiles(issuesWithTypes(issues, null))]} />;
  const tabs = pages ? [{ value: 'issues', label: W.issuesTab }, { value: 'pages', label: W.pagesTab }] : null;
  return (
    <Box data-crawl-report="">
      {soFar ? <SoFar label={soFar.label} announce={soFar.announce} /> : null}
      {scoreFirst ? null : tiles}
      <SeoScoreCard score={summary?.score ?? null} crawler={summary?.crawler ?? null} fullAudit={fullAudit}
        pending={soFar ? SCAN_SO_FAR.scoreAtDone : null} />
      {scoreFirst ? tiles : null}
      <ContentCard tabs={tabs} tab={tab} onTab={setTab} label={W.issuesTab}>
        {/* No issues, or no pages read, is the list's own state card, in Site audit's words. */}
        {tab === 'issues' && issues.length ? <Filters options={options} total={issues.length} value={filter} onChange={setFilter} /> : null}
        {tab === 'issues' && issues.length && !kept.length ? <Typography variant="body2" sx={{ px: 2, pb: 2 }}>{W.filterNone}</Typography> : null}
        {tab === 'issues' && (kept.length || !issues.length) ? <IssueList issues={kept} group="severity" pages={read == null ? null : Number(read)} onOpen={setOpen} /> : null}
        {tab === 'pages' ? pages : null}
      </ContentCard>
      <IssueDrawer issue={open} onClose={() => setOpen(null)} readOnly crawler={summary?.crawler ?? null} onCopy={copy}
        onDraft={NOOP} onPurpose={NOOP} onCheckAgain={NOOP} onOpenDrafts={NOOP} />
    </Box>
  );
}

CrawlReport.propTypes = {
  /** A stored `native-1` summary: issues, documents, score, crawler. */
  summary: PropTypes.object,
  /** The run's own page count, when the summary carries none. */
  pagesCrawled: PropTypes.number,
  /** The Pages tab's body (SEO reports: the crawl's pages, a page at a time). */
  pages: PropTypes.node,
  /** CVL-793 Q2: where the score card links the full audit when a check did not run (the free result: /start). */
  fullAudit: PropTypes.string,
  /** CVL-604 (the owner's 1667 ask, Orch 8 Nov): the free result puts its score card before the counts, so the score is on a phone's
   *  first screen after the run folds; the room keeps its order. */
  scoreFirst: PropTypes.bool,
  /** CVL-604: a running free scan's "so far" line ({ label, announce }); null for a finished report. */
  soFar: PropTypes.shape({ label: PropTypes.string.isRequired, announce: PropTypes.string.isRequired }),
};
