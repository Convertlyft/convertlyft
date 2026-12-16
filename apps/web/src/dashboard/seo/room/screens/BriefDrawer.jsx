import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Pill, RoomHeader, StateCard, TableSkeleton } from '../kit';
import HelpTip from '../HelpTip';
import { BRIEF_TIPS } from '../tips';
import { fmtDate, fmtNum, fmtVol, lengthOk, pathOf } from '../format';
import { roomAction, roomEdit, sayRefusal, useRoomRead } from '../api';
import { useRoomStore } from '../store';
import RunningChip from '../../../components/notifications/RunningChip';
import { GateCard } from './GateCard';
import BriefLimit from '../../../components/upgrade/BriefLimit';
import BriefFacts from './BriefFacts';
import BriefInvite from './BriefInvite'; // CVL-479: where the server offers it (CVL_WRITER_INVITES, Owner or Admin); invites on a complete brief
import BriefPublished from './BriefPublished'; // CVL-482 2.1
import { DraftEditor } from './Drafts'; // CVL-482 3.4: the brief's Draft tab
import { briefCopy, writeBrief } from '../briefCopy';
import { RESULTS, SEO_ACTION as A, SEO_BRIEFS as BW, SEO_ROOM as W } from '../../../../../../../packages/db/src/owner-words';
import { ActionButton, RefusalBanner, WaitingCard, showRefusal } from '../action';
import { useBriefAdds } from '../briefAdds';
import { marketLabel, parseMarketKey } from '../markets';
import { viewLongJob } from '../longJobs';
import { makeBrief, useBriefSpend } from './makeBrief';
import { readWaitLine, readDoneNote } from '../brief-read-line'; // CVL-461 S16/S8

/**
 * SEO room rebuild (PRD §7) — the competitor page brief: what the top pages do
 * that yours does not (only items ≥3 pages and ≥60% agree on), the keywords to
 * add, and suggestions written for your site. A GET never generates one:
 * "Generate brief" runs make-brief on press.
 */
export function Section({ title, children, right = null }) {
  const tip = BRIEF_TIPS[title.replace(/ \(\d+\)$/, '')];
  return (
    <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Stack direction="row" sx={{ alignItems: 'center', mb: 1 }}>
        <Typography component="h3" sx={{ fontWeight: 600 }}>{title}</Typography>
        {tip ? <HelpTip text={tip} /> : null}
        <Box sx={{ flexGrow: 1 }} />
        {right}
      </Stack>
      {children}
    </Card>
  );
}
Section.propTypes = { title: PropTypes.string.isRequired, children: PropTypes.node, right: PropTypes.node };

export function Count({ kind, text }) {
  const n = String(text ?? '').length;
  return <Pill tone={lengthOk(kind, text) ? 'success' : 'warning'} title={kind === 'title' ? 'Good between 30 and 60 characters' : 'Good between 120 and 160 characters'}>{n} chars</Pill>;
}
Count.propTypes = { kind: PropTypes.string.isRequired, text: PropTypes.string };

/** S26 (Q26): the to-do list shows this many; the rest are counted. */
const TODO_MAX = 5;

/** S26: the writer's options when it gave several (titleOptions / metaOptions), else its one title or meta. */
export const optionsOf = (list, one) => [...new Set([...(Array.isArray(list) ? list : []), ...(one ? [one] : [])].filter((x) => typeof x === 'string' && x.trim()))].slice(0, 3);


/** Touch-ups #9: a checklist item in owner words. */
export function itemLabel(c) {
  if (c.kind === 'question') return `Answer "${c.item}"`;
  if (c.kind === 'topic') return `Cover ${c.item}`;
  if (c.kind === 'schema') return `Add ${c.item} markup`;
  if (c.kind === 'title') return `Use "${c.item}" in your title`;
  if (c.kind === 'h1') return `Use "${c.item}" in your main heading`;
  if (c.kind === 'length') return c.yours != null ? `${c.item} (you: ${c.yours})` : c.item;
  return c.item;
}
/** CVL-482 1.11: the brief's named steps (BriefsList's strip): Google read, top pages read, writing, the claim check. */
export const BRIEF_STEPS = [['google', BW.stageGoogle], ['pages', BW.stagePages], ['writing', BW.stageWriting], ['facts', BW.stageFacts]];
export function briefSteps(stage) {
  const at = BRIEF_STEPS.findIndex(([k]) => k === stage);
  return BRIEF_STEPS.map(([key, label], i) => ({ key, label, state: i < at ? 'done' : i === at ? 'now' : 'todo' }));
}

/* [removed when published: a note that named a real site or a private business detail] */
const whereOf = (market, read) => {
  const key = parseMarketKey(market);
  return marketLabel(key ?? (read != null ? { locationCode: Number(read) } : null));
};

/**
 * #7: the brief while its top pages are read. The "we'll let you know" promise is made only to a
 * viewer the brief will actually tell (they pressed: `notifyViewer` from the read); anyone else gets
 * "Check again" alone. B2: it names the stage and BriefBody reads it again every POLL_MS, so nobody has
 * to press anything to see it finish. CVL-482 1.11 (owner Q8, Q9): the Long waiting card — the named steps,
 * "Usually about N min" from this site's own briefs (none under 3), that the owner can leave, what is left of the
 * month's briefs, and the country and device it reads behind "Change".
 */
export function BriefWaiting({ notifyViewer = false, pages = 0, stage = null, usualMinutes = null, left = null, change = null, readTime = null, onRefresh }) {
  const at = stage ?? (pages > 0 ? 'pages' : 'google');
  // CVL-461 S16/S8 (seo_queue_lanes): the read step says its wait for a crawler slot, then how long the read took.
  const wait = readWaitLine(readTime);
  const steps = briefSteps(at).map((st) => (st.key !== 'pages' ? st : { ...st, label: wait ?? `${st.label}${readDoneNote(readTime)}` }));
  return (
    <>
      {notifyViewer ? <RunningChip sx={{ mb: 1 }} /> : null}
      <WaitingCard title={at === 'pages' && pages > 0 ? `${A.makingBrief}: reading ${pages} top pages` : A.makingBrief} steps={steps}
        usualMinutes={usualMinutes} left={left} change={change} action={<Button onClick={onRefresh} sx={{ alignSelf: 'flex-start' }}>Check again</Button>} />
    </>
  );
}
BriefWaiting.propTypes = { notifyViewer: PropTypes.bool, pages: PropTypes.number, stage: PropTypes.string, usualMinutes: PropTypes.number, left: PropTypes.object, change: PropTypes.object, readTime: PropTypes.object, onRefresh: PropTypes.func.isRequired };

/** B2: how often an unfinished brief (pages being read, or suggestions being written) is read again. */
export const POLL_MS = 15_000;

/** #7: a brief that did not finish — the reason, and what is left of the month before the press (DESIGN §9). */
export function BriefDidntFinish({ ws = null, reason = null, onRetry }) {
  const spend = useBriefSpend();
  return (
    <StateCard kind="waiting" title="This brief didn't finish" text={reason ?? 'We could not finish reading the top pages for this search.'}
      action={(
        <Stack sx={{ alignItems: { sm: 'flex-end' } }} spacing={0.5}>
          {/* CVL-482 1.11: Long + Spend — what it uses on the button; none left, nothing is sent. */}
          <ActionButton kind="long" variant="contained" size="medium" label="Try again" spend={spend} run={onRetry} />
          <BriefLimit ws={ws} />
        </Stack>
      )} />
  );
}
BriefDidntFinish.propTypes = { ws: PropTypes.string, reason: PropTypes.string, onRetry: PropTypes.func.isRequired };

/** CVL-482 3.6: a rebuild of a brief already counted this month (Ready, made since the 1st) uses none (seo-allowances countedThisMonth). */
export function rebuildIsFree(b, now = new Date()) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return b?.status === 'ready' && b.suggestionsStatus !== 'failed' && !b.freeBuild && b.generatedAt != null && Date.parse(b.generatedAt) >= start; // CVL-626: a free rebuild counted none
}

/** Try again on failed suggestions: after the sweep's two tries, or at once on a free rebuild (CVL-626: the sweep leaves it). */
export const showTryAgain = (b) => Number(b?.suggestions?.retries ?? 0) >= 2 || b?.freeBuild === true;
const hostOfUrl = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return String(u ?? ''); } };

/**
 * Owner 2026-10-20: how a brief was written, on the brief itself — the search and page it is for, the top pages it
 * read, the searches the owner added, what the claim check kept and blanked and why (suggestions.gate, as Drafts
 * shows it), a title that fell back to the search, and the way to write it again.
 */
export function BriefHowWritten({ ws = null, b, onRemake }) {
  const spend = useBriefSpend();
  const free = rebuildIsFree(b);
  const read = (b.topUrls ?? []).filter((t) => t.crawlStatus === 'ok').map((t) => hostOfUrl(t.url));
  const added = Object.entries(b.decisions ?? {}).filter(([, d]) => d === 'add').map(([k]) => k);
  const gate = b.suggestions?.gate ?? null;
  // Pane 4 (#1181): said from what fell back — the title, the main heading or both — never where the words came from.
  const fb = gate?.fallback ?? {};
  const fellBack = fb.title && fb.h1 && fb.title === fb.h1 ? `The writer’s title and main heading didn’t pass the check, so both are: “${fb.title}”.`
    : [fb.title ? `The writer’s title didn’t pass the check, so the page title is: “${fb.title}”.` : null,
      fb.h1 ? `The writer’s main heading didn’t pass the check, so it is: “${fb.h1}”.` : null].filter(Boolean).join(' ');
  return (
    <Section title={W.howWritten}>
      <Stack spacing={0.75}>
        <Typography variant="body2">For the search “{b.keyword}”, {b.page ? <>your page {pathOf(b.page)}</> : 'a new page'}.</Typography>
        <Typography variant="body2">
          {read.length ? `Read ${read.length} of ${(b.topUrls ?? []).length} top pages: ${[...new Set(read)].join(', ')}.` : 'No top page could be read.'}
        </Typography>
        {added.length ? <Typography variant="body2">Searches you added: {added.join(', ')}.</Typography> : null}
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>Facts about your business come only from your own pages and notes; anything else is left for you to fill in.</Typography>
        {fellBack ? <Typography variant="body2">{fellBack}</Typography> : null}
        {gate ? <Typography variant="body2">The check kept {gate.kept} {gate.kept === 1 ? 'line' : 'lines'}{(gate.blanked ?? []).length || (gate.dropped ?? []).length ? '' : ' and changed nothing'}.</Typography> : null}
        <GateCard gate={gate} />
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          {/* CVL-482 3.6 (owner Q8): Long + Spend — what it uses on the button, or that it is free. */}
          <ActionButton kind="long" label={W.makeBriefAgain} spend={free ? null : spend} run={onRemake} />
          {free ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{BW.rebuildFree}</Typography> : <BriefLimit ws={ws} />}
        </Stack>
      </Stack>
    </Section>
  );
}
BriefHowWritten.propTypes = { ws: PropTypes.string, b: PropTypes.object.isRequired, onRemake: PropTypes.func.isRequired };

const GROUP_TABS = [['supporting', 'Supporting'], ['questions', 'Questions'], ['related', 'Topics']];

/**
 * CVL-482 1.1 (owner Q2): what the page of a refresh brief lost — its Google views 28 against 28, and the searches
 * that lost the most (or, when Search Console gave none, the page's own total only, said so).
 */
export function BriefLost({ lost }) {
  const times = (n) => `${fmtNum(n)} ${n === 1 ? 'time' : 'times'}`;
  return (
    <Section title={BW.lostTitle}>
      <Typography variant="body2" data-brief="lost">Google showed this page {times(lost.views)} in the last 28 days, {fmtNum(Math.max(0, lost.before - lost.views))} fewer than the 28 days before ({fmtNum(lost.before)}).</Typography>
      {lost.searches?.length ? (
        <Stack component="ul" spacing={0.25} sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
          {lost.searches.map((x) => <Typography component="li" variant="body2" key={x.query} sx={{ overflowWrap: 'anywhere' }}>“{x.query}”: {fmtNum(x.before)} → {fmtNum(x.views)} times shown</Typography>)}
        </Stack>
      ) : null}
      {/* CVL-482 live fix 3: no searches stored (none sent, or an empty list) says so, never an empty list. */}
      {lost.searches?.length ? null : <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>{BW.lostNoSearches}</Typography>}
    </Section>
  );
}
BriefLost.propTypes = { lost: PropTypes.object.isRequired };

export function BriefBody({ ws, keyword, page = null, market = null, go, toast, onFullPage = null, onClose = null, back = null, draftTab = null }) {
  const [tick, setTick] = React.useState(0);
  const [groupTab, setGroupTab] = React.useState('supporting');
  const [titlesView, setTitlesView] = React.useState(false);
  const [picked, setPicked] = React.useState(null); // S26 (app-13): the meta title the owner chose
  const [started, setStarted] = React.useState(false); // CVL-482 1.12: pressed here; the waiting card shows at once
  const spend = useBriefSpend();
  const adds = useBriefAdds(ws, { market, toast }); // CVL-532: Create starts that search's brief too
  const briefsReading = useRoomStore().briefsReading;
  // CVL-482 1.1: `page` reads the brief locked to that page (Refresh this page), whatever its search.
  const { data: b, loading, error } = useRoomRead('brief', ws, { keyword, market, page }, tick);
  const refresh = () => setTick((t) => t + 1);
  const waiting = b?.status === 'queued' || b?.status === 'crawling'
    || (['ready', 'not-enough-evidence'].includes(b?.status) && b?.suggestionsStatus === 'pending' && !b?.relevance?.offTarget);
  React.useEffect(() => {
    if (!waiting) return undefined;
    const id = setInterval(() => setTick((t) => t + 1), POLL_MS);
    return () => clearInterval(id);
  }, [waiting]);
  React.useEffect(() => {
    if (b?.briefId && b.status === 'ready') roomAction('open-brief', ws, { briefId: b.briefId });
  }, [ws, b?.briefId, b?.status]);
  // CVL-482 1.11: the brief is on screen, so the menu's watch shows no dot or toast for it; once ready here, it is seen.
  const readyHere = b?.status === 'ready' && b?.suggestionsStatus !== 'pending';
  React.useEffect(() => viewLongJob(ws, b?.keyword || keyword, page, readyHere), [ws, b?.keyword, keyword, page, readyHere]);
  // One press: make-brief, then the waiting card (CVL-482 1.12). Resolves false when it did not start.
  const make = async (body) => {
    const r = await makeBrief(ws, body, spend);
    if (!r) return false;
    setStarted(true);
    refresh();
    return true;
  };
  // What is left now, as the server counts it; nothing while a press's count is still being read (makeBrief.js).
  const left = spend && !briefsReading ? { left: spend.left, limit: spend.limit } : null;
  const change = go ? { where: whereOf(market, b?.market), onClick: () => go('settings') } : null;
  const waitingCard = (stage, pages = 0) => (
    <BriefWaiting notifyViewer={b?.notifyViewer} stage={stage} pages={pages} usualMinutes={b?.usualMinutes ?? null} left={left} change={change} readTime={b?.readTime ?? null} onRefresh={refresh} />
  );

  // CVL-482 3.6 (owner Q8): a Short / Long press — resolves false on a refusal, which the banner says (the real reason
  // and one next step), so the button goes back to its label instead of ticking.
  const act = async (action, body, done, what) => {
    const r = await roomAction(action, ws, body);
    if (!r.ok) return sayRefusal(what, r);
    done?.(r);
    refresh();
    return true;
  };
  // Instant: Add / Skip / Add all show at once with a toast of at most 3 words and Undo; a refusal puts them back.
  const decided = (keywords, to) => ({ brief: (d) => ({ ...d, decisions: { ...(d.decisions ?? {}), ...Object.fromEntries(keywords.map((k) => [k, to])) } }) });
  const decide = (keywords, decision) => roomEdit(ws, {
    action: 'brief-keyword', body: { briefId: b.briefId, keywords, decision }, patch: decided(keywords, decision),
    message: keywords.length > 1 ? BW.searchesAdded : decision === 'add' ? BW.searchAdded : BW.searchSkipped,
    what: keywords.length > 1 ? `add ${keywords.length} searches to the brief` : `${decision} “${keywords[0]}”`,
    back: { action: 'brief-keyword', body: { briefId: b.briefId, keywords, decision: 'none' }, patch: decided(keywords, undefined), what: 'undo that' },
  });
  // Short: the copy, then the tick; a browser that refuses the clipboard is said in the banner with what to do.
  const copyBrief = (text) => writeBrief(text).then(() => { toast?.(BW.copied); return true; },
    () => { showRefusal({ what: 'copy the brief', reason: BW.copyFailed, next: BW.copyNext }); return false; });

  // S26 design (app-13): "SEO content brief · /page", Copy brief beside it. On its own page the room's header (with
  // the way back to the list); in the drawer (the table of every stored search) a smaller one with full page and ×.
  const s0 = b?.suggestions ?? {};
  const titles = optionsOf(s0.titleOptions, s0.title);
  const chosen = titles.includes(picked) ? picked : titles[0] ?? null;
  const copy = b?.suggestionsStatus === 'ready' && !b?.relevance?.offTarget ? (
    <ActionButton kind="short" variant="contained" label={BW.copyBrief} busyLabel={A.copying} doneLabel={A.copied}
      run={() => copyBrief(briefCopy({ ...b, suggestions: { ...s0, titleOptions: [chosen, ...titles.filter((t) => t !== chosen)].filter(Boolean) } }, BW, (RESULTS[b.why?.siteType] ?? RESULTS.unknown).many, itemLabel))} />
  ) : null;
  const where = b?.page ? pathOf(b.page) : `${BW.newPage} for “${keyword}”`;
  // CVL-482 1.1: a brief locked to its page opens titled "Refresh /path"; its search is the brief's own.
  const locked = b?.locked ? b.page : page;
  const kw = b?.keyword || keyword;
  const title = locked ? `${BW.refresh} ${pathOf(locked)}` : `${BW.briefHeading} · ${where}`;
  const head = back ? <RoomHeader back={back} title={title} actions={copy} /> : (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
      {/* CVL-482 1.1: the title wraps: "Refresh /a-long-product-path" must read whole on a phone. */}
      <Typography component="h2" variant="h6" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {title}
      </Typography>
      {copy}
      {onFullPage ? <Button size="small" onClick={onFullPage}>Open full page ↗</Button> : null}
      {onClose ? <IconButton aria-label="Close brief" onClick={onClose}>×</IconButton> : null}
    </Stack>
  );
  const pad = back ? 0 : 2;
  // In the drawer (a modal) the room's banner sits behind it: a refusal here is said here too.
  const banner = back ? null : <RefusalBanner />;
  if (loading && !b) return <Box sx={{ p: pad }}>{head}<TableSkeleton rows={6} /></Box>;
  if (error) return <Box sx={{ p: pad }}>{head}<StateCard kind="failed" title="This brief did not load" text={error} action={<Button variant="contained" onClick={refresh}>Retry</Button>} /></Box>;

  if ((!b || b.status === 'none') && started) return <Box sx={{ p: pad }}>{head}{waitingCard('google')}</Box>;
  if (!b || b.status === 'none') {
    return (
      <Box sx={{ p: pad }}>
        {head}
        {banner}
        <StateCard kind="waiting" title={locked ? BW.refreshNone : 'No brief for this search yet'}
          text={locked ? BW.refreshNoneText : 'A brief studies the pages that rank for it and compares them with yours.'}
          action={(
            // CVL-482 live fix 3: the button keeps its room beside the words, on one line (it wrapped to 3 at 133 px).
            <Stack sx={{ alignItems: { sm: 'flex-end' }, flexShrink: 0 }} spacing={0.5}>
              {/* CVL-482 1.11/1.12: Long + Spend — "Make brief · uses 1 of N"; one press, then the waiting card. */}
              <ActionButton kind="long" variant="contained" size="medium" label={BW.makeBrief} spend={spend} sx={{ whiteSpace: 'nowrap' }}
                run={() => make({ keyword: keyword || undefined, market, ...(locked ? { page: locked } : {}) })} />
              <BriefLimit ws={ws} />
            </Stack>
          )} />
        {b?.lost ? <Box sx={{ mt: 2 }}><BriefLost lost={b.lost} /></Box> : null}
      </Box>
    );
  }
  if (b.status === 'queued' || b.status === 'crawling') {
    return <Box sx={{ p: pad }}>{head}{waitingCard(b.status === 'crawling' ? 'pages' : 'google', b.status === 'crawling' ? (b.topUrls ?? []).length : 0)}</Box>;
  }

  // #7: a brief that did not finish says why (the sweep's plain reason) and starts over on the press.
  if (b.status === 'failed') {
    return <Box sx={{ p: pad }}>{head}{banner}<BriefDidntFinish ws={ws} reason={b.reason} onRetry={() => make({ keyword: kw, market })} /></Box>;
  }

  const ev = b.evidence ?? { crawled: 0, blocked: 0 };
  const read = b.read ?? { read: ev.crawled, of: ev.crawled + ev.blocked };
  const offTarget = b.relevance?.offTarget === true;
  const partial = b.status === 'not-enough-evidence';
  const checklist = partial && titlesView ? b.titlesOnly?.checklist ?? [] : b.checklist ?? [];
  const groups = b.groups ?? {};
  const decisions = b.decisions ?? {};
  const list = (groupTab === 'supporting' ? groups.supporting ?? [] : (groups[groupTab] ?? []).map((k) => ({ keyword: k, volume: null })));
  const s = b.suggestions ?? {};
  // CVL-482 3.4 (owner Q10): on its own page a brief with a draft has two tabs, Brief and Draft (Drafts folds in here).
  const tabs = draftTab && back && b.after?.draftId ? (
    <Tabs value={draftTab.open ? 'draft' : 'brief'} onChange={(_, v) => draftTab.onTab(v)} aria-label={title} sx={{ minHeight: 44, mb: 2, borderBottom: 1, borderColor: 'divider' }}>
      {[['brief', BW.briefTab], ['draft', BW.draftTab]].map(([v, l]) => <Tab key={v} value={v} label={l} sx={{ minHeight: 44, textTransform: 'none' }} />)}
    </Tabs>
  ) : null;
  if (tabs && draftTab.open) return <DraftEditor ws={ws} id={b.after.draftId} back={back.onClick} backLabel={back.label} tabs={tabs} toast={toast} refresh={refresh} />;
  return (
    <Box sx={{ p: pad }}>
      {head}
      {tabs}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary', flexGrow: 1 }}>From our scan · read {fmtDate(b.generatedAt)}</Typography>
        {b.briefId ? <BriefInvite ws={ws} briefId={b.briefId} keyword={kw} toast={toast} canInvite={b.state === 'complete' && !offTarget} /> : null}
      </Stack>

      {banner}
      {/* CVL-482 1.11: the top pages are read and the suggestions are being written: the waiting card, step 3. */}
      {waiting ? waitingCard('writing') : null}
      {b.lost ? <BriefLost lost={b.lost} /> : null}
      {offTarget ? (
        <Section title="This search may not suit a page like yours">
          <Typography variant="body2"><Box component="span" sx={{ color: 'warning.main', fontWeight: 600 }}>Off target: </Box>{b.relevance.message}</Typography>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>Page types are estimated. We dropped this from {W.menuPlans}.</Typography>
        </Section>
      ) : null}

      {partial ? null : <BriefFacts b={b} titles={b.suggestionsStatus === 'ready' ? titles : []} title={chosen} onTitle={setPicked}
        metas={b.suggestionsStatus === 'ready' ? optionsOf(s.metaOptions, s.meta) : []} onAudit={go ? () => go('audit') : null} />}
      {/* CVL-482 2.1: I've published → Confirmed live → Worked, and Track. */}
      {partial || offTarget || b.suggestionsStatus !== 'ready' ? null : <BriefPublished ws={ws} b={b} market={market} toast={toast} onChanged={refresh} />}

      {/* S26: the checklist itself is Do + Check above; this keeps what was read and, for a thin brief, its own list. */}
      <Section title={partial ? "What top pages do that you don't" : 'Top pages read'} right={<Typography variant="caption" sx={{ color: 'text.secondary' }}>read {read.read} of {read.of} top pages{readDoneNote(b.readTime)}{ev.lowConfidence ? ' · lower confidence' : ''}</Typography>}>
        {partial ? (
          <Box sx={{ mb: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {read.of === 0 ? b.reason ?? 'No ranking pages to study for this search yet.' : `We could not read enough of the pages that rank for this search (${read.read} of ${read.of}) to make a plan.`}
            </Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', mt: 1, flexWrap: 'wrap' }}>
              {/* CVL-482 3.6: Long + Spend (a brief counts once it is Ready); the waiting card follows in place. */}
              <ActionButton kind="long" variant="contained" label="Try again" spend={spend} run={() => act('brief-retry', { keyword: kw, market }, () => setStarted(true), `try “${kw}” again`)} />
              <BriefLimit ws={ws} />
              {b.titlesOnly ? <Button size="small" onClick={() => setTitlesView((v) => !v)}>{titlesView ? 'Hide page titles' : 'Use page titles only'}</Button> : null}
            </Stack>
            {titlesView && b.titlesOnly ? <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>From {b.titlesOnly.of} page {b.titlesOnly.of === 1 ? 'title' : 'titles'} only.</Typography> : null}
          </Box>
        ) : null}
        {!partial || checklist.length === 0 ? null : (
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 0, listStyle: 'none' }}>
            {checklist.slice(0, TODO_MAX).map((c) => (
              <Stack sx={{ alignItems: 'center' }} component="li" key={`${c.kind}:${c.item}`} direction="row" spacing={1}>
                <Typography variant="body2" sx={{ flexGrow: 1 }}>• {itemLabel(c)}</Typography>
                <Pill>{c.agree} of {c.of} pages</Pill>
                {b.page ? <Pill tone="error" title="Your page does not have this">yours ✕</Pill> : null}
              </Stack>
            ))}
            {checklist.length > TODO_MAX ? <Typography component="li" variant="caption" sx={{ color: 'text.secondary' }}>and {checklist.length - TODO_MAX} {BW.moreToDo}</Typography> : null}
          </Stack>
        )}
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          {b.page ? <>Your page: {b.page}</> : "You don't have a page for this yet"}
        </Typography>
        {b.failures ? (
          <Box component="details" sx={{ mt: 0.5, '& summary': { cursor: 'pointer', color: 'text.secondary', fontSize: 12, minHeight: 24 } }}>
            <summary>{b.failures.text}</summary>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{b.failures.domains.join(', ')}</Typography>
          </Box>
        ) : null}
      </Section>

      <Section title="Keywords to add">
        <Tabs value={groupTab} onChange={(_, v) => setGroupTab(v)} sx={{ minHeight: 36, mb: 1 }}>
          {GROUP_TABS.map(([v, l]) => <Tab key={v} value={v} sx={{ minHeight: 36, textTransform: 'none' }} label={`${l} (${(v === 'supporting' ? groups.supporting : groups[v])?.length ?? 0})`} />)}
        </Tabs>
        {/* S3b: one press for every search not yet decided. */}
        {list.filter((k) => !decisions[k.keyword]).length > 1 ? (
          <Stack direction="row" sx={{ justifyContent: 'flex-end', mb: 0.5 }}>
            <ActionButton kind="instant" label={`Add all (${list.filter((k) => !decisions[k.keyword]).length})`} run={() => decide(list.filter((k) => !decisions[k.keyword]).map((k) => k.keyword), 'add')} />
          </Stack>
        ) : null}
        {list.length === 0 ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>None found for this group.</Typography> : list.map((k) => (
          <Stack key={k.keyword} direction="row" spacing={1} sx={{ alignItems: 'center', minHeight: 36 }}>
            <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0 }}>
              {k.keyword}
              {k.variants?.length ? <Box component="span" title={k.variants.join(', ')} sx={{ color: 'text.secondary', fontSize: 12, ml: 1 }}>+{k.variants.length} similar</Box> : null}
            </Typography>
            {groupTab === 'supporting' ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{fmtVol(k.volume)}</Typography> : null}
            {decisions[k.keyword] ? <Pill>{decisions[k.keyword] === 'add' ? 'Added' : 'Skipped'}</Pill> : (
              <>
                <ActionButton kind="instant" variant="text" label="Add" run={() => decide([k.keyword], 'add')} />
                <ActionButton kind="instant" variant="text" label="Skip" run={() => decide([k.keyword], 'skip')} />
              </>
            )}
          </Stack>
        ))}
      </Section>

      {offTarget ? null : <Section title="Suggested for your page" right={b.suggestionsStatus === 'ready' ? (
        <Stack direction="row" spacing={1}>
          <ActionButton kind="short" variant="contained" label="Send to Drafts" busyLabel={BW.sending} doneLabel={BW.sent}
            run={() => act('apply-brief', { briefId: b.briefId, target: 'draft', title: chosen }, (r) => go?.(...(r.body?.draftId ? ['opportunities', { brief: kw, tab: 'draft' }] : ['drafts'])), 'send the brief to Drafts')} />
        </Stack>
      ) : null}>
        {b.suggestionsStatus === 'credits-out' ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Suggestions resume when your limit resets.</Typography>
        ) : b.suggestionsStatus === 'failed' ? (
          // Owner 2026-10-19: tried by itself up to twice (the sweep); then it says so, with one button.
          showTryAgain(b) ? (
            <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
              <Typography variant="body2">We couldn&apos;t write suggestions for this page.</Typography>
              <ActionButton kind="long" label="Try again" spend={spend} run={() => act('make-brief', { keyword: kw, market, retrySuggestions: true }, null, 'write the suggestions again')} />
            </Stack>
          ) : <Typography variant="body2" sx={{ color: 'text.secondary' }}>Suggestions didn&apos;t write the first time. We try again by ourselves within minutes.</Typography>
        ) : b.suggestionsStatus !== 'ready' ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Writing suggestions for your page. This updates by itself.</Typography>
        ) : (
          <Stack spacing={1}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>Written by our model — check every line before publishing</Typography>
            {partial ? <Typography variant="body2">{BW.metaTitle}: {chosen ?? '—'}</Typography> : null}
            {(s.body ?? []).length || (s.faq ?? []).length ? (
              <Stack direction="row" spacing={1}><Typography variant="body2" sx={{ width: 64, color: 'text.secondary' }}>Body</Typography><Typography variant="body2">{(s.body ?? []).length} {(s.body ?? []).length === 1 ? 'section' : 'sections'} · {(s.faq ?? []).length} FAQ {(s.faq ?? []).length === 1 ? 'answer' : 'answers'}{s.fillIns ? ` · ${s.fillIns} ${s.fillIns === 1 ? 'thing' : 'things'} only you can fill in` : ''}</Typography></Stack>
            ) : null}
            <Stack direction="row" spacing={1}><Typography variant="body2" sx={{ width: 64, color: 'text.secondary' }}>Schema</Typography><Typography variant="body2">{(s.schema ?? []).join(', ') || '—'}</Typography></Stack>
          </Stack>
        )}
      </Section>}

      {offTarget || b.suggestionsStatus === 'pending' ? null : <BriefHowWritten ws={ws} b={b} onRemake={() => act('make-brief', { keyword: kw, market, force: true }, () => setStarted(true), `make the brief for “${kw}” again`)} />}

      {(groups.spinoffs ?? []).length ? (
        <Section title={`New pages to make (${groups.spinoffs.length})`}>
          {groups.spinoffs.map((k) => (
            <Stack key={k.keyword} direction="row" spacing={1} sx={{ alignItems: 'center', minHeight: 36 }}>
              <Typography variant="body2" sx={{ flexGrow: 1 }}>{k.keyword}</Typography>
              {/* CVL-482 1.11 / 3.6: Instant — a toast of at most 3 words with Undo; a refusal is the banner. */}
              <ActionButton kind="instant" variant="text" label="Create" disabled={adds.busy} run={() => adds.run([k.keyword])} />
              <ActionButton kind="instant" variant="text" label="Track" run={() => roomEdit(ws, {
                action: 'track-keywords', body: { keywords: [k.keyword], market }, message: A.searchTracked, what: `track “${k.keyword}”`,
                back: { action: 'untrack-keywords', body: { keywords: [k.keyword], market }, message: A.trackingStopped, what: `stop tracking “${k.keyword}”` },
              })} />
            </Stack>
          ))}
        </Section>
      ) : null}
    </Box>
  );
}
BriefBody.propTypes = { ws: PropTypes.string.isRequired, keyword: PropTypes.string.isRequired, page: PropTypes.string, market: PropTypes.string, go: PropTypes.func, toast: PropTypes.func, onFullPage: PropTypes.func, onClose: PropTypes.func, back: PropTypes.object, draftTab: PropTypes.object };

/**
 * Right drawer 560px; a full-screen sheet on a phone. Esc closes and focus returns (MUI Modal). CVL-482: either ends
 * above the toasts (UndoToasts' --undo-toasts-h), so a toast never covers the brief's buttons.
 */
export default function BriefDrawer({ open, onClose, ...rest }) {
  const phone = useMediaQuery((t) => t.breakpoints.down('sm'));
  return (
    <Drawer anchor={phone ? 'bottom' : 'right'} open={open} onClose={onClose}
      slotProps={{ paper: { sx: { width: phone ? '100%' : 560, height: 'calc(100% - var(--undo-toasts-h, 0px))', ...(phone ? { bottom: 'var(--undo-toasts-h, 0px)' } : {}) }, 'aria-label': BW.briefHeading } }}>
      {open ? <BriefBody {...rest} onClose={onClose} /> : null}
    </Drawer>
  );
}
BriefDrawer.propTypes = { open: PropTypes.bool.isRequired, onClose: PropTypes.func.isRequired };
