import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, StatStrip, StateCard } from '../kit';
import { fmtNum } from '../format';
import { roomAction, useRoomRead } from '../api';
import { issueTitle } from '../../copy-table';
import { SEO_ROOM as W } from '../../../../../../../packages/db/src/owner-words';
import SeoExpertPages from '../../SeoExpertPages';
import SeoCrawlCompare from '../../SeoCrawlCompare';
import SeoSpeed from '../../SeoSpeed';
import SeoAgentsSection from '../../SeoAgentsSection';
import SeoLogsSection from '../../SeoLogsSection';
import { CrawlSettings } from './audit/CrawlKeep';
import IssueDrawer from './audit/IssueDrawer';
import { useIssueActions } from './audit/issue-actions';
import { IssueTypeToolbar, useIssueTypes, useOneIssueTypes } from './audit/IssueTypes';
import CrawlLive, { CrawlButton, CrawlWaiting, useCrawl } from '../CrawlLive';
import { ActionButton, nextStepOf, showRefusal } from '../action';
import { viewCrawlJob } from '../longJobs';
import { DownloadCrawl } from '../../SeoAuditHeader';
import { runningLabel } from '../../run-kind';
import CrawlPrice from '../CrawlPrice'; // S25: the crawl's allowance line before the press, as the old Overview showed it
import BuyPages from '../BuyPages'; // CVL-872 (b) and (c)
import { stoppedCard } from './audit/scan-facts';
import DuplicateFixes from './audit/DuplicateFixes'; // CVL-461 S32
import ChromeExtensionHint from '../../../components/ChromeExtensionHint'; // CVL-906
import { auditRunShown, clearedCounts, newerRunLine } from './audit/run-shown';
import { countedIssues } from './audit/open-counts'; // CVL-500 B: the line on Home counts the same
import { crawledLine, pagesNotCoveredLine } from './audit/crawled-line'; // the header's scan line (S43 pace, S45 unchanged)
import { layoutsByIssue } from '../../../../../seo-layout-items.mjs';
import { ListCrawlNote } from '../../SeoListCrawl';
import { crawlerUnreachableNote, loginOutcome, notAssessedNote } from '../../audit-native';
import { EXPECTABLE_ISSUES, groupsPresent, issuesWithTypes } from '../../issue-page-types';
import { CRAWL_DEFAULT, CRAWL_PAGE_STEPS } from '../../../../../seo-crawl-defaults.mjs';

const TABS = [
  { value: 'issues', label: 'Issues' }, { value: 'pages', label: 'Pages' }, { value: 'history', label: 'History' },
  { value: 'speed', label: 'Speed' }, { value: 'advanced', label: 'Advanced' },
];
// CVL-482 3.6 (inventory #13): a schedule can be switched off; every scheduled crawl spends the month's pages.
const SCHEDULE_WORDS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', off: 'Off' };

import { sendFunnelStep } from '../../../internals/fix-funnel-track';
// IssueList and countTiles live in ./audit/issue-list (CVL-602: CrawlReport server-renders them without this screen's graph).
import { IssueList, countTiles } from './audit/issue-list';
export { IssueList, countTiles, fixFirstKeys, severityCounts } from './audit/issue-list';


/** "Schedule: Weekly · up to 50 pages · sources: sitemap + links", or the unset line. */
export function scheduleLine(ctx = {}) {
  if (!ctx.crawlSchedule) return 'No crawl schedule yet: crawls run only when you press Run crawl now.';
  if (ctx.crawlSchedule === 'off') return 'Crawl schedule: off. Crawls run only when you press Run crawl now.';
  const sources = (ctx.crawlSources?.length ? ctx.crawlSources : ['sitemap', 'links']).join(' + ');
  return `Schedule: ${SCHEDULE_WORDS[ctx.crawlSchedule] ?? ctx.crawlSchedule} · up to ${fmtNum(ctx.crawlMaxPages ?? CRAWL_DEFAULT.maxPages)} pages · sources: ${sources}`;
}

export function ScheduleDialog({ open, ctx, onClose, onSave }) {
  const [schedule, setSchedule] = React.useState(ctx?.crawlSchedule ?? CRAWL_DEFAULT.schedule);
  const [maxPages, setMaxPages] = React.useState(ctx?.crawlMaxPages ?? CRAWL_DEFAULT.maxPages);
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="crawl-schedule-title">
      <DialogTitle id="crawl-schedule-title">Crawl schedule</DialogTitle>
      <DialogContent>
        <RadioGroup row value={schedule} onChange={(e) => setSchedule(e.target.value)} aria-label="How often">
          {Object.entries(SCHEDULE_WORDS).map(([k, l]) => <FormControlLabel key={k} value={k} control={<Radio />} label={l} />)}
        </RadioGroup>
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {schedule === 'off' ? 'No crawl runs by itself. Run crawl now still works.' : 'Each scheduled crawl uses pages from your plan, as Run crawl now does.'}
        </Typography>
        <TextField select size="small" label="Pages up to" value={maxPages} disabled={schedule === 'off'} onChange={(e) => setMaxPages(Number(e.target.value))} sx={{ mt: 2, minWidth: 160 }}>
          {CRAWL_PAGE_STEPS.map((n) => <MenuItem key={n} value={n}>{fmtNum(n)}</MenuItem>)}
        </TextField>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <ActionButton kind="short" variant="contained" label="Save" run={() => onSave({ schedule, maxPages, sources: ctx?.crawlSources ?? ['sitemap', 'links'] })} />
      </DialogActions>
    </Dialog>
  );
}
ScheduleDialog.propTypes = { open: PropTypes.bool, ctx: PropTypes.object, onClose: PropTypes.func, onSave: PropTypes.func };


/**
 * SEO room rebuild (PRD §9) — Site audit: the crawl's header and strip, the
 * schedule card, and Issues / Pages / History / Speed / Advanced. Pages, History,
 * Speed and Advanced render the room's existing views (real data, no prices).
 */
/** CVL-388 S3: what the run newer than the full crawl shown was, in one sentence. */
export default function SiteAudit({ ws, params = {}, tab, room, tick, refresh, go, setParams, toast }) {
  const { data, loading, error } = useRoomRead('audit', ws, {}, tick);
  const [open, setOpen] = React.useState(null);
  const [editing, setEditing] = React.useState(false);
  const [settings, setSettings] = React.useState(false);
  const latest = data?.latest ?? null;
  const ctx = room.context ?? {};
  const crawl = useCrawl({ ws, latest, maxPages: ctx.crawlMaxPages ?? CRAWL_DEFAULT.maxPages, refresh });
  React.useEffect(() => viewCrawlJob(ws), [ws]); // CVL-482 3.6: a crawl that finishes on this screen needs no menu dot
  const acts = useIssueActions({ ws, latest, recheckRun: data?.recheckRun ?? null, open, refresh }); // CVL-388: Check again / Write the fix, shown in the drawer
  const { shown, recheck, newer } = auditRunShown(data);
  const layouts = React.useMemo(() => (data?.layoutItems ? layoutsByIssue(shown?.summary?.templates) : null), [data?.layoutItems, shown]);
  const summary = shown?.summary ?? {};
  const allIssues = Array.isArray(summary.issues) ? summary.issues : [];
  // S3d: issues the owner said are on purpose stop counting; listed at the end with Undo.
  const issues = countedIssues(shown, room?.onPurpose ?? []);
  const purposeful = allIssues.filter((i) => (room?.onPurpose ?? []).includes(i.issueId));
  // CVL-388 S9-1: a to-do's "Show me" lands here with focus=<issue id> — that issue's card opens once the
  // crawl's issues are in, once per focus. One the latest crawl no longer has is said plainly below the list.
  const focus = typeof params.focus === 'string' ? params.focus : '';
  const focusHit = focus ? allIssues.find((i) => i.issueId === focus) ?? null : null;
  const opened = React.useRef('');
  const viaShowMe = React.useRef(''); // CVL-461 S5: the card the focus effect opened, until it is counted
  React.useEffect(() => {
    if (!focusHit || opened.current === focus) return;
    opened.current = focus;
    viaShowMe.current = focusHit.issueId;
    setOpen(focusHit);
  }, [focus, focusHit]);
  // CVL-461 S5 — the fix funnel: this screen seen, and each finding card opened (a to-do's Show me says so).
  React.useEffect(() => { void sendFunnelStep('audit_view', ws); }, [ws]);
  const openId = open?.issueId ?? null;
  React.useEffect(() => {
    if (!openId) return;
    void sendFunnelStep('issue_open', ws, { issue: openId, via: viaShowMe.current === openId ? 'show_me' : 'list' });
    viaShowMe.current = '';
  }, [openId]); // eslint-disable-line react-hooks/exhaustive-deps -- once per card opened
  // CVL-388 S9-4: the "N smaller crawl problems" to-do lands with only=<ids> — just those, with a way to all.
  const only = typeof params.only === 'string' && params.only ? new Set(params.only.split(',')) : null;
  const listed = only ? issues.filter((i) => only.has(i.issueId)) : issues;
  // PT21: group and filter by page type (in the URL, like every room filter).
  // CVL-388 S3: by who fixes it unless the URL asks for severity or page type.
  const group = params.group === 'type' ? 'type' : params.group === 'severity' ? 'severity' : 'lane';
  const ptype = typeof params.ptype === 'string' ? params.ptype : '';
  const marked = Object.keys(room?.notAProblemPages ?? {}); // CVL-398: pages marked not a problem
  const types = useIssueTypes({ ws, runId: shown?.id, issues, wantAll: group === 'type' || ptype !== '', tick, marked });
  // A drawer opened on a finding the list has no page types for yet reads that one finding's.
  const one = useOneIssueTypes({ ws, runId: shown?.id, issueId: open && !open.groups && types.inUse && types.available ? open.issueId : null });
  if (loading && !data) return <RoomSkeleton />;
  const sorting = types.pending > 0;
  // Until the first read answers, a noindex finding may still move to Expected: hold the list.
  const holdList = types.firstPending && issues.some((i) => EXPECTABLE_ISSUES.includes(i.issueId) || marked.includes(i.issueId));
  const openIssue = open && !open.groups && one ? issuesWithTypes([open], { [open.issueId]: one })[0] : open;
  // Grouped or filtered only once every finding's page types are in; the list by severity until then.
  const typesReady = Boolean(types.inUse && types.available && types.byIssue) && !sorting && !types.failed;
  const typedIssues = issuesWithTypes(issues, types.byIssue);
  // The filter's choices: the groups with pages (while sorting, those so far); every type before a full read.
  const options = types.complete ? groupsPresent(typedIssues)
    : sorting ? [...new Set([...groupsPresent(typedIssues), ...(ptype ? [ptype] : [])])] : null;
  const pages = summary.documents ?? summary.run?.pagesCrawled ?? null;
  const site = data?.siteUrl ?? room.site ?? 'Your site';
  // CVL-482 3.6: a Short press — saved, the dialog closes with a toast; refused, it closes and the banner (which a
  // dialog would cover) says the real reason and one next step.
  const saveSchedule = async (body) => {
    const r = await roomAction('set-crawl-schedule', ws, body);
    if (!r.ok) { setEditing(false); showRefusal({ what: 'the crawl schedule', reason: r.reason, next: nextStepOf(r) }); return false; }
    setEditing(false);
    toast('Crawl schedule saved');
    refresh();
    return true;
  };
  // CVL-398 (0459): with `page`, that page only; the issue's other pages still count.
  const markOnPurpose = async (issue, on, page, wrong = false) => {
    const at = page ? { page, run: shown?.id } : wrong ? { wrong, run: shown?.id } : {}; // CVL-461 S25b: This is wrong
    const r = await roomAction('issue-on-purpose', ws, { issueId: issue.issueId, on, ...at });
    // Refused: the drawer closes so the banner (which it would cover) is in sight.
    if (!r.ok) { setOpen(null); showRefusal({ what: on ? 'mark it Not a problem' : 'count it again', reason: r.reason, next: nextStepOf(r) }); return; }
    setOpen(null);
    // CVL-482 3.6 (owner Q8): a toast of at most 3 words, with Undo.
    toast(on ? (page ? 'Page marked' : 'Issue not counted') : 'Counted again',
      on ? () => roomAction('issue-on-purpose', ws, { issueId: issue.issueId, on: false, ...at }).then(refresh) : undefined);
    refresh();
  };
  // CVL-461 S11: with every page loaded (seo_issue_pages_all), each page with its value; else the crawl's sample pages.
  const copyForDeveloper = async (issue, how, all = null) => {
    const listed = all ? all.pages.map((p) => (p.value ? `${p.url} — now: ${p.value}` : p.url)) : issue.samples ?? [];
    const rest = all && all.next !== null ? ['…and more pages (SEO › Site audit lists them all)'] : [];
    const text = [issueTitle(issue), '', how ?? issue.fix ?? '', '', 'Pages:', ...listed, ...rest].join('\n');
    // CVL-482 3.6: a Short press — the button's own tick says Copied; a refusal says why in the banner.
    try {
      await navigator.clipboard.writeText(text);
      void sendFunnelStep('copy_developer', ws, { issue: issue.issueId });
      return true;
    } catch {
      showRefusal({ what: 'copy it', reason: 'This browser did not let the page copy.', next: 'Select the words in the card and copy them yourself.' });
      return false;
    }
  };
  // CVL-872 (owner Q-872b-place b1): a crawl cut at its page limit that found more than the pages left, where a pack is sold.
  // Its Buy more pages is the header's one: the quote's (c) is left out while it shows.
  const notCovered = room?.pack ? pagesNotCoveredLine(summary, room.pagesLeft ?? null) : null;
  const status = latest ? <Pill tone={latest.status === 'done' ? 'success' : latest.status === 'failed' ? 'error' : 'info'}>{latest.status === 'done' ? 'Done' : latest.status === 'failed' ? 'Failed' : runningLabel(latest)}</Pill> : null;
  return (
    <Box>
      <RoomHeader
        title={String(site).replace(/^https?:\/\//, '').replace(/\/$/, '')}
        status={status}
        meta={crawledLine({ shown, summary, pages })}
        note={notCovered ? (
          <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }} data-pages-not-covered="">
            <Typography variant="body2">{notCovered}</Typography>
            <BuyPages ws={ws} pack={room.pack} refresh={refresh} />
          </Stack>
        ) : null}
        actions={(
          <Stack direction="row" spacing={1}>
            <Stack sx={{ alignItems: 'flex-end' }}><CrawlButton crawl={crawl} variant="contained" /><CrawlPrice maxPages={room?.context?.crawlMaxPages} pagesLeft={room?.pagesLeft ?? null} buy={!notCovered && room?.pack ? <BuyPages ws={ws} pack={room.pack} refresh={refresh} /> : null} /></Stack>
            {/* CVL-482 3.6: fetched (a refusal is a sentence, never a raw JSON page), the crawl shown. */}
            {shown?.id ? <DownloadCrawl ws={ws} run={shown} label="Export" /> : null}
          </Stack>
        )}
      />
      <ChromeExtensionHint />
      {crawl.running && !crawl.recheck ? <CrawlWaiting runs={data?.runs} /> : null}
      {crawl.running && !crawl.recheck && latest?.taskId ? <CrawlLive ws={ws} runId={latest.taskId} onDone={refresh} soFar={data?.soFar === true} /> : null}
      {crawlerUnreachableNote(latest) ? <StateCard kind="waiting" title={crawlerUnreachableNote(latest).title} text={crawlerUnreachableNote(latest).text} /> : null}
      {loginOutcome(summary) ? <StateCard kind={loginOutcome(summary).state === 'not-assessed' ? 'failed' : 'waiting'} title={loginOutcome(summary).title} text={loginOutcome(summary).text} /> : null}
      {notAssessedNote(summary) ? <StateCard kind="waiting" title={notAssessedNote(summary).title} text={notAssessedNote(summary).text} /> : null}
      <ListCrawlNote summary={summary} />
      <DuplicateFixes summary={shown?.summary} />
      {recheck && newer !== 'failed' && !stoppedCard(latest, shown) ? <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>{newerRunLine(newer, recheck, ...clearedCounts(shown))}</Typography> : null}
      {stoppedCard(latest, shown) ? (
        <StateCard kind="failed" title={stoppedCard(latest, shown).title} text={stoppedCard(latest, shown).text} action={<CrawlButton crawl={crawl} color="error" label="Run again" />} />
      ) : latest?.status === 'failed' ? (
        <StateCard kind="failed" title={`Crawl failed: ${latest.summary?.reason ?? latest.summary?.run?.error ?? 'the crawler stopped'}`} text="The crawl before it is still shown below." action={<CrawlButton crawl={crawl} color="error" label="Retry" />} />
      ) : null}
      {error && !data ? <StateCard kind="failed" title="The site audit did not load" text="We could not read your crawls just now. Nothing has changed on your site." action={<Button onClick={refresh}>Try again</Button>} /> : null}
      {!latest && data ? <StateCard kind="waiting" title="Nothing crawled yet" text="The site audit appears after the first crawl." action={<CrawlButton crawl={crawl} />} /> : null}
      {shown ? (
        <StatStrip tiles={[
          { label: 'Pages crawled', value: fmtNum(pages) },
          countTiles(typedIssues, holdList)[0],
          { label: 'Avg response', value: summary.run?.summary?.avgLoadTimeMs != null ? `${fmtNum(summary.run.summary.avgLoadTimeMs)} ms` : '—' },
          countTiles(typedIssues, holdList)[1],
        ]} />
      ) : null}
      <Card variant="outlined" sx={{ p: 1.5, mb: 2 }}>
        <Stack sx={{ alignItems: 'center' }} direction="row" spacing={1}>
          <Typography variant="body2" sx={{ flexGrow: 1 }}>{scheduleLine(ctx)}</Typography>
          <Button size="small" onClick={() => setEditing(true)}>Edit</Button>
          <Button size="small" onClick={() => setSettings(true)}>Crawl settings</Button>
        </Stack>
      </Card>
      <ContentCard tabs={TABS} tab={tab ?? 'issues'} onTab={(t) => setParams({ tab: t })} label="Site audit"
        toolbar={(tab ?? 'issues') === 'issues' && issues.length > 0 ? (
          <IssueTypeToolbar group={group} type={ptype} options={options} sorting={sorting || types.firstPending} failed={types.failed} waiting={types.firstPending}
            types={types.firstPending || types.failed || (types.inUse && types.available)}
            onGroup={(g) => setParams({ group: g === 'lane' ? undefined : g })} onType={(t) => setParams({ ptype: t || undefined })} />
        ) : null}>
        {(tab ?? 'issues') === 'issues' && holdList ? (
          // Held, not hidden: the toolbar's status line says why ("Sorting findings by page type…").
          <Box sx={{ p: 2 }} aria-busy="true">{Array.from({ length: Math.min(issues.length, 8) }, (_, i) => <Skeleton key={i} height={36} />)}</Box>
        ) : null}
        {(tab ?? 'issues') === 'issues' && focus && allIssues.length > 0 && !focusHit ? (
          <Typography role="status" variant="body2" sx={{ px: 2, pt: 1.5, color: 'text.secondary' }}>
            The latest crawl no longer finds this issue. At the weekly check its to-do leaves your list (under Fixed, if you pressed “I fixed it”).
          </Typography>
        ) : null}
        {(tab ?? 'issues') === 'issues' && only ? (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, pt: 1.5, flexWrap: 'wrap' }}>
            <Typography role="status" variant="body2" sx={{ color: 'text.secondary' }}>
              {`Showing the ${listed.length} smaller ${listed.length === 1 ? 'problem' : 'problems'} from What to do.`}
            </Typography>
            <Button size="small" onClick={() => setParams({ only: undefined })}>Show every problem</Button>
          </Stack>
        ) : null}
        {(tab ?? 'issues') === 'issues' && !holdList && latest ? (
          <IssueList issues={listed} byIssue={types.byIssue} group={group !== 'type' || typesReady ? group : 'severity'} type={typesReady ? ptype : ''}
            marked={group === 'lane' ? purposeful : []} onUnmark={(i) => markOnPurpose(i, false)} pages={pages == null ? null : Number(pages)} layouts={layouts}
            sharedOrder={data?.sharedOrder === true}
            onOpen={(i) => setOpen(typedIssues.find((t) => (t.issueId ?? t.title) === (i.issueId ?? i.title)) ?? i)} />
        ) : null}
        {(tab ?? 'issues') === 'issues' && purposeful.length && group !== 'lane' ? (
          <Box sx={{ px: 2, pb: 2 }}>
            <Typography variant="overline" sx={{ color: 'text.secondary' }}>{W.onPurposeList} ({purposeful.length}) — not counted</Typography>
            {purposeful.map((i) => (
              <Stack key={i.issueId} direction="row" sx={{ alignItems: 'center', minHeight: 40 }}>
                <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0, color: 'text.secondary' }}>{issueTitle(i)}</Typography>
                <ActionButton kind="instant" variant="text" label="Undo" run={() => markOnPurpose(i, false)} />
              </Stack>
            ))}
          </Box>
        ) : null}
        {tab === 'pages' ? <Box sx={{ p: 2 }}><SeoExpertPages ws={ws} tick={tick} /></Box> : null}
        {tab === 'history' ? <Box sx={{ p: 2 }}><SeoCrawlCompare ws={ws} tick={tick} /></Box> : null}
        {tab === 'speed' ? <Box sx={{ p: 2 }}><SeoSpeed ws={ws} /></Box> : null}
        {tab === 'advanced' ? <Stack spacing={2} sx={{ p: 2 }}><SeoAgentsSection ws={ws} tick={tick} /><SeoLogsSection ws={ws} tick={tick} refresh={refresh} crawl={crawl} /></Stack> : null}
      </ContentCard>
      <IssueDrawer issue={openIssue} onClose={() => setOpen(null)} onDraft={acts.writeFix} onPurpose={markOnPurpose} onCheckAgain={acts.checkAgain} onCopy={copyForDeveloper}
        recheck={acts.recheckOf(openIssue)} fixOf={(url) => acts.fixOf(openIssue, url)} onOpenDrafts={() => go('drafts')} toast={toast}
        canMarkPage={Boolean(types.inUse && types.available)} crawler={summary.crawler ?? null} pagesLeft={room?.pagesLeft ?? null}
        ws={ws} runId={shown?.id ?? null}
        cleared={(shown?.summary?.cleared ?? []).find((c) => c.issueId === openIssue?.issueId)?.pages ?? []}
        setAside={data?.setAside === true} siteUrl={shown?.summary?.run?.startUrl ?? null}
        layout={openIssue ? layouts?.get(openIssue.issueId) ?? null : null} />
      <CrawlSettings ws={ws} open={settings} onClose={() => setSettings(false)} site={data?.siteUrl ?? room?.site ?? null} crawling={data?.latest?.status === 'posted'} pagesLeft={room?.pagesLeft ?? null} onStarted={refresh} />
      {editing ? <ScheduleDialog open ctx={ctx} onClose={() => setEditing(false)} onSave={saveSchedule} /> : null}
    </Box>
  );
}

SiteAudit.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, room: PropTypes.object, tick: PropTypes.number,
  refresh: PropTypes.func, go: PropTypes.func, setParams: PropTypes.func, toast: PropTypes.func,
};
