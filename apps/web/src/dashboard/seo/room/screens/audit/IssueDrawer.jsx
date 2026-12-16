import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Pill } from '../../kit';
import { fmtNum, pathOf } from '../../format';
import { copyFor, issueTitle } from '../../../copy-table';
import { severityPillLabel } from '../../../issue-card';
import { trustLine } from '../../../../../../seo-trust-line.mjs';
import { FIXABLE, FIX_IDS } from '../../../../../../seo-fix-ids.mjs';
import { SEO_ACTION as A, SEO_ROOM as W } from '../../../../../../../../packages/db/src/owner-words';
import { laneOf } from '../../../../../../seo-audit-noise.mjs';
import { countLine, expectedNote } from '../../../issue-page-types';
import { recheckWords } from './recheck';
import { ActionButton } from '../../action';
import CrawlPrice from '../../CrawlPrice';
import { useIssuePages } from './issue-pages';
import { layoutLine } from '../../../../../../seo-layout-items.mjs';

// CVL-616: the drawer's presses are 44 px taps on a phone (min-height; wider screens keep the same look).
const TAP = { minWidth: 44, minHeight: 44 };

/** First sentence of the crawler's fix text: the one line under "why it matters". */
const firstSentence = (s) => String(s ?? '').split(/(?<=\.)\s/)[0];
const pagesWord = (n) => `${fmtNum(n)} ${n === 1 ? 'page' : 'pages'}`;

// The field a fix writes, its name and the length it aims for (seo-fix-draft.mjs LIMITS).
const FIELDS = {
  title: { noun: 'page title', label: 'New page title', aim: '30 to 60', ok: (n) => n >= 30 && n <= 60 },
  meta: { noun: 'meta description', label: 'New meta description', aim: '120 to 160', ok: (n) => n >= 120 && n <= 160 },
  h1: { noun: 'main heading (H1)', label: 'New main heading (H1)', aim: 'under 70', ok: (n) => n > 0 && n < 70 },
};
const lengthLine = (field, text) => {
  const n = String(text ?? '').length;
  return `${fmtNum(n)} characters · ${FIELDS[field].ok(n) ? 'a good length' : `aim for ${FIELDS[field].aim}`}`;
};

/** "By page type" in the drawer: one line per group, and the pages where the finding is expected. */
function ByPageType({ issue }) {
  if (!issue.groups && !issue.expectedCount) return null;
  return (
    <Box>
      <Typography variant="overline">By page type</Typography>
      {(issue.groups ?? []).map((g) => <Typography key={g.key} variant="body2">{countLine(g.key, g.count)}</Typography>)}
      {issue.expectedCount > 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {expectedNote(issue.expected.map((e) => e.type))}: {pagesWord(issue.expectedCount)}, not counted as an issue.
        </Typography>
      ) : null}
    </Box>
  );
}
ByPageType.propTypes = { issue: PropTypes.object.isRequired };

/** A Copy button: a Short press (CVL-482 3.6), its tick says Copied. */
function CopyButton({ text, onCopy }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); return true; } catch { onCopy?.('Could not copy. Select the words and copy them.'); return false; }
  };
  return <ActionButton kind="short" label="Copy" doneLabel="Copied" busyLabel="Copying…" run={copy} disabled={!text} />;
}
CopyButton.propTypes = { text: PropTypes.string, onCopy: PropTypes.func };

const TONE = { waiting: 'info.main', failed: 'error.main', fixed: 'success.main', still: 'warning.main' };

/** Check again's state, in the drawer under its buttons: checking, the answer, or why not with Try again. */
function RecheckStatus({ state, onRetry }) {
  const w = recheckWords(state);
  if (!w) return null;
  return (
    <Box data-recheck={state.kind} role={w.tone === 'failed' ? 'alert' : 'status'} aria-live="polite"
      sx={{ p: 1.5, borderLeft: '4px solid', borderLeftColor: TONE[w.tone], bgcolor: 'action.hover', borderRadius: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>{w.title}</Typography>
      {w.text ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{w.text}</Typography> : null}
      {w.retry ? <ActionButton kind="long" variant="text" label="Try again" run={onRetry} sx={{ mt: 0.5 }} /> : null}
    </Box>
  );
}
RecheckStatus.propTypes = { state: PropTypes.object, onRetry: PropTypes.func.isRequired };

/** Under one affected page: Write the fix's state — writing, the written fix to copy, or why not and what next. */
function FixPanel({ issue, url, fix, onDraft, onOpenDrafts, toast }) {
  const field = FIXABLE[issue.issueId]?.[0] ?? 'meta';
  const [own, setOwn] = React.useState(null);
  if (!fix) return null;
  if (fix.phase === 'writing') {
    return <Typography role="status" variant="body2" sx={{ color: 'text.secondary', pb: 1 }}>{`Writing a new ${FIELDS[field].noun} for ${pathOf(url)} from the page’s own words… This takes a few seconds.`}</Typography>;
  }
  if (fix.phase === 'done') {
    const fields = Object.keys(fix.written ?? {}).filter((k) => FIELDS[k] && fix.written[k]);
    return (
      <Stack spacing={1} role="status" sx={{ pb: 1.5 }}>
        {fields.map((k) => (
          <Box key={k}>
            <Typography variant="overline">{FIELDS[k].label}</Typography>
            <Typography variant="body2" sx={{ p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1, overflowWrap: 'anywhere' }}>{fix.written[k]}</Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
              <Typography variant="caption" sx={{ flexGrow: 1, color: 'text.secondary' }}>{lengthLine(k, fix.written[k])}</Typography>
              <CopyButton text={fix.written[k]} onCopy={toast} />
            </Stack>
          </Box>
        ))}
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Typography variant="caption" sx={{ flexGrow: 1, color: 'text.secondary' }}>
            {fields.length ? 'Saved in Drafts. Paste it into your site editor; then press Check again.' : 'Saved in Drafts.'}
          </Typography>
          <Button size="small" onClick={onOpenDrafts}>Open Drafts</Button>
        </Stack>
      </Stack>
    );
  }
  return (
    <Stack spacing={1} role="alert" sx={{ pb: 1.5 }}>
      <Typography variant="body2">{`Not written. ${fix.reason}`}</Typography>
      <Stack direction="row" spacing={1}>
        <ActionButton kind="short" label="Try again" busyLabel="Writing…" doneLabel="Written" run={() => onDraft(issue, url)} />
        {own === null ? <Button size="small" onClick={() => setOwn('')}>Write it yourself</Button> : null}
      </Stack>
      {own !== null ? (
        <Box>
          <TextField multiline minRows={2} fullWidth size="small" label={`Your ${FIELDS[field].noun}`} value={own} onChange={(e) => setOwn(e.target.value)} />
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
            <Typography variant="caption" sx={{ flexGrow: 1, color: 'text.secondary' }}>{lengthLine(field, own)}</Typography>
            <CopyButton text={own} onCopy={toast} />
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );
}
FixPanel.propTypes = { issue: PropTypes.object.isRequired, url: PropTypes.string.isRequired, fix: PropTypes.object, onDraft: PropTypes.func.isRequired, onOpenDrafts: PropTypes.func.isRequired, toast: PropTypes.func };

/**
 * S3d (2026-10-15): one card per issue. The words are the copy table's (copy-table.js, reviewed,
 * one set of words per finding), the crawler's own text when the table has none. "Write the fix"
 * only where a new title, meta description or main heading fixes it (seo-fix-draft.mjs FIXABLE);
 * every issue gets "Copy for your developer", "Check again" (re-reads just these pages) and
 * "Not a problem" (stops counting it; Undo in the list).
 * CVL-388 (owner 2026-10-22): Check again and Write the fix show their state and answer HERE, not in a toast:
 * `recheck` is recheckState's answer for this issue, `fixOf(url)` each page's fix (issue-actions.js).
 */
export default function IssueDrawer({ issue, onClose, onDraft, onPurpose, onCheckAgain, onCopy, recheck = null, fixOf = () => null, onOpenDrafts, toast, canMarkPage = false, crawler = null, pagesLeft = null, ws = null, runId = null, cleared = [], setAside = false, siteUrl = null, layout = null, readOnly = false }) {
  // CVL-461 S11 (seo_issue_pages_all): every affected page with its value; off, the crawl's sample pages as before.
  const all = useIssuePages(ws, runId, issue?.issueId ?? null, cleared, { setAside, siteUrl });
  const valueOf = new Map(all.pages.filter((p) => p.value).map((p) => [p.url, p.value]));
  const pages = all.enabled ? all.pages.map((p) => p.url) : issue?.samples ?? [];
  const expectedOn = new Map((issue?.expected ?? []).flatMap((e) => (e.urls ?? []).map((u) => [u, e.type])));
  const allExpected = issue?.shown === 0 && issue?.expectedCount > 0;
  const row = issue ? copyFor(issue.issueId, issue.proof) : null;
  const why = row?.why ?? firstSentence(issue?.fix) ?? null;
  const how = row?.howToFix ?? issue?.fix ?? null;
  // CVL-616: read-only (an SEO report of any site, CrawlReport.jsx): why, how and the pages, with no press that acts on
  // [removed when published: a note that named a real site or a private business detail]
  const writable = !readOnly && Boolean(issue && FIX_IDS.has(issue.issueId));
  const checking = recheck?.kind === 'checking';
  // Check again reads the crawl's sample pages, as before: the full list is for reading, not for one press to re-crawl.
  const recheckUrls = !readOnly && (issue?.samples ?? []).length ? issue.samples : null;
  return (
    <Drawer anchor="right" open={Boolean(issue)} onClose={onClose} slotProps={{ paper: { sx: { width: { xs: '100%', sm: 560 }, p: { xs: 2, sm: 3 } } } }}>
      {issue ? (
        <Stack spacing={2} role="dialog" aria-label={issueTitle(issue)}>
          <Stack sx={{ alignItems: 'center' }} direction="row">
            <Typography component="h2" variant="h6" sx={{ flexGrow: 1, minWidth: 0 }}>{issueTitle(issue)}</Typography>
            <Button color="inherit" onClick={onClose} aria-label="Close" sx={TAP}>×</Button>
          </Stack>
          <Box sx={{ alignSelf: 'flex-start' }}><Pill tone={allExpected ? 'neutral' : ['critical', 'error'].includes(issue.severity) ? 'error' : issue.severity === 'warning' ? 'warning' : 'neutral'}>{severityPillLabel(issue, allExpected)}</Pill></Box>
          {/* CVL-461 S25: how sure, as cvl_seo_audit, the XLSX and the shared report say it. */}
          {trustLine(issue.issueId, crawler) ? <Typography variant="caption" data-trust sx={{ color: 'text.secondary', mt: -1 }}>{trustLine(issue.issueId, crawler)}</Typography> : null}
          {why ? (
            <Box>
              <Typography variant="overline">{W.whyItMatters}</Typography>
              <Typography variant="body2">{why}</Typography>
            </Box>
          ) : null}
          <Box>
            <Typography variant="overline">{W.howToFix}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{how ?? 'No fix text was recorded with this crawl.'}</Typography>
            {/* CVL-461 S12 (seo_layout_items): a template-wide finding is one fix in its layout. */}
            {layout ? <Typography variant="body2" data-layout sx={{ mt: 0.5, fontWeight: 600 }}>{layoutLine(layout, issue.shown ?? issue.pageCount)}.</Typography> : null}
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
              {/* pp972: the line follows the lane the list shows (laneOf), never a second list. */}
              {{ you_fix: writable ? W.youFixIt : W.youFixItEditor, developer: W.developerFixesIt, not_a_problem: W.notAProblemLine }[laneOf(issue.issueId)]}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            {/* CVL-482 3.6 (owner Q8): Copy is Short (its tick), Check again Long (its state in place below), Not a problem Instant (Undo). */}
            <ActionButton kind="short" label={W.copyForDeveloper} doneLabel={A.copied} busyLabel={A.copying} run={() => onCopy(issue, how, all.enabled ? all : null)} sx={TAP} />
            {recheckUrls ? <ActionButton kind="long" busyLabel={W.checkingAgain} disabled={checking} label={checking ? W.checkingAgain : W.checkAgain} run={() => onCheckAgain(issue, recheckUrls)} sx={TAP} /> : null}
            {readOnly ? null : <ActionButton kind="instant" variant="text" label={W.onPurpose} run={() => onPurpose(issue, true)} sx={TAP} />}
            {/* CVL-461 S25b (owner Q59): the same mark, and the finding is sent to us to check the checker. */}
            {readOnly ? null : <ActionButton kind="instant" variant="text" label={W.thisIsWrong} run={() => onPurpose(issue, true, undefined, true)} sx={TAP} />}
          </Stack>
          {/* Check again re-reads these pages from the month's pages: said before the press (Spend, in true words). */}
          {recheckUrls && !checking ? <CrawlPrice maxPages={recheckUrls.length} pagesLeft={pagesLeft} /> : null}
          {recheckUrls ? <RecheckStatus state={recheck} onRetry={() => onCheckAgain(issue, recheckUrls)} /> : null}
          <ByPageType issue={issue} />
          <Box>
            <Typography variant="overline">Affected pages ({fmtNum(issue.pageCount ?? pages.length)})</Typography>
            {/* CVL-444 S2: set aside is said, never silent (the same pages What to do sets aside). */}
            {issue.setAside > 0 ? (
              <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
                {`${fmtNum(issue.setAside)} more ${issue.setAside === 1 ? 'page carries' : 'pages carry'} it but ${issue.setAside === 1 ? 'is' : 'are'} not counted: ${issue.setAside === 1 ? 'it looks' : 'they look'} deliberate (cart, checkout, account, thank-you or search).`}
              </Typography>
            ) : null}
            {pages.map((url) => {
              const fix = writable && !expectedOn.has(url) ? fixOf(url) : null;
              return (
                <Box key={url} data-page={url} sx={{ borderBottom: '1px solid', borderColor: 'divider' }}>
                  <Stack direction="row" sx={{ alignItems: 'center', minHeight: 44 }}>
                    <Box title={url} sx={{ flexGrow: 1, minWidth: 0, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pathOf(url)}</Box>
                    {expectedOn.get(url) === 'not_a_problem'
                      ? <><Typography variant="body2" sx={{ color: 'text.secondary', fontSize: 12, ml: 1, whiteSpace: 'nowrap' }}>{W.notAProblemHere}</Typography>
                        <ActionButton kind="instant" variant="text" label="Undo" run={() => onPurpose(issue, false, url)} /></>
                      : expectedOn.has(url)
                        ? <Typography variant="body2" sx={{ color: 'text.secondary', fontSize: 12, ml: 1, whiteSpace: 'nowrap' }}>{expectedNote([expectedOn.get(url)])}</Typography>
                        : <>
                          {writable ? (
                            <ActionButton kind="short" variant="text" busyLabel="Writing…" doneLabel="Written" run={() => onDraft(issue, url)}
                              disabled={fix?.phase === 'writing'} label={fix?.phase === 'writing' ? 'Writing…' : fix?.phase === 'done' ? 'Write again' : W.writeTheFix} />
                          ) : null}
                          {/* CVL-398: deliberate on this page only; offered only where a page mark counts (page types read). */}
                          {canMarkPage ? <ActionButton kind="instant" variant="text" label={W.onPurposeHere} run={() => onPurpose(issue, true, url)} /> : null}
                        </>}
                  </Stack>
                  {valueOf.has(url) ? (
                    <Typography variant="body2" sx={{ color: 'text.secondary', fontSize: 12, pb: 0.5, overflowWrap: 'anywhere' }}>Now: {valueOf.get(url)}</Typography>
                  ) : null}
                  <FixPanel issue={issue} url={url} fix={fix} onDraft={onDraft} onOpenDrafts={onOpenDrafts} toast={toast} />
                </Box>
              );
            })}
            {all.enabled && all.next !== null ? (
              <Button size="small" sx={{ mt: 1 }} disabled={all.loading} onClick={all.more}>
                {all.loading ? 'Loading…' : all.failed ? 'Those did not load. Show more' : 'Show more'}
              </Button>
            ) : null}
          </Box>
        </Stack>
      ) : null}
    </Drawer>
  );
}
IssueDrawer.propTypes = {
  issue: PropTypes.object, onClose: PropTypes.func.isRequired, onDraft: PropTypes.func.isRequired, onPurpose: PropTypes.func.isRequired,
  onCheckAgain: PropTypes.func.isRequired, onCopy: PropTypes.func.isRequired, recheck: PropTypes.object, fixOf: PropTypes.func,
  onOpenDrafts: PropTypes.func.isRequired, toast: PropTypes.func, canMarkPage: PropTypes.bool, crawler: PropTypes.object, pagesLeft: PropTypes.number, ws: PropTypes.string, runId: PropTypes.string, cleared: PropTypes.array, setAside: PropTypes.bool, siteUrl: PropTypes.string, layout: PropTypes.object, readOnly: PropTypes.bool,
};
