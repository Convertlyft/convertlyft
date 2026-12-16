import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { ContentCard, EmptyWord, Pill, RoomHeader, RoomTable, StatStrip, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { GSC_WAITING, GSC_WORDS, gscHealthState } from '../gsc-state';
import { exportHref, refreshAfter, roomAction, sayRefusal, useRoomRead } from '../api';
import { INTENT_WORDS, SOURCE_WORDS, countOf, difficultyTone, fmtDate, fmtNum, fmtVol, pathOf, rankLabel } from '../format';
import { pageOf, cursorAt, sortParam } from './paging';
import { CrawlButton, useCrawl } from '../CrawlLive';
import CrawlPrice from '../CrawlPrice';
import { TRACK_WORDS as TW, checksTip, howHardLabel, trackedLabel } from '../trackWords';
import { DAILY_LIMIT as DL, GSC_REFUSED, SEO_EMPTY as E, SEO_ACTION as A } from '../../../../../../../packages/db/src/owner-words';
import { ActionButton, DONE_MS, WaitingCard, startRefusal } from '../action';
import { useBriefAdds } from '../briefAdds';
import KeywordLimit from '../../../components/upgrade/KeywordLimit';


/**
 * Keywords (PRD §4): every keyword mapped to the page that targets it, tagged
 * by where it came from (crawl / Search Console / search data), with volume,
 * difficulty and intent. Tiles are quick filters; filters, sort and page live
 * in the URL. Bulk: Track · Add to opportunities · Mark not money (each with Undo).
 */
/** The bulk bar, in order: each acts on the selected rows and offers Undo. */
export const BULK_LABELS = Object.freeze([TW.track, TW.addToPlans, 'Mark not money', 'Mark money']);
const BULK_KINDS = ['track', 'opportunity', 'notMoney', 'money'];
/** CVL-482 3.6 (owner Q8): the filter fields are tap targets too — 44 px tall on a phone, 36 on a computer. */
const FIELD_SX = { '& .MuiInputBase-input': { py: { xs: '13px', sm: '9px' } } };

/** CVL-482 1.10 (owner Q4): the Position cell; a search no check has read says so instead of a bare "—". */
export function positionCell(r) {
  const label = rankLabel(r);
  return label === '—' ? <EmptyWord>{E.notReadYet}</EmptyWord> : label;
}

/** A tracked position as the owner reads it: past the checked depth is "not in 100", never 101. */
export function posLabel(p) {
  if (p == null) return '—';
  return p > 100 ? 'not in 100' : p;
}

export default function Keywords({ ws, room, params, tick, refresh, go, setParams, toast }) {
  const flow = useRoomRead('flow', ws, {}, tick);
  const audit = useRoomRead('audit', ws, {}, tick);
  const crawl = useCrawl({ ws, latest: audit.data?.latest ?? null, refresh, toast });
  const sort = sortParam(params.sort, 'volume');
  const query = {
    room: 1, market: params.market, page: params.pg, source: params.src, intent: params.intent, q: params.q,
    money: params.money, gap: params.gap, unmapped: params.unmapped, tracked: params.tracked, sort: sort.key, cursor: params.cursor,
  };
  // CVL-532 (owner 2026-10-27): a page title or heading with no search data is not a keyword; it is listed under its own heading.
  const kw = useRoomRead('keywords', ws, { ...query, headings: 0 }, tick);
  const heads = useRoomRead('keywords', ws, { ...query, headings: 1, cursor: params.hc }, tick);
  const [selected, setSelected] = React.useState(new Set());
  const [adding, setAdding] = React.useState(false);
  const d = kw.data;
  const rows = d?.rows ?? [];
  const tiles = d?.tiles ?? {};
  const keywordCount = (tiles.all ?? 0) - (tiles.headings ?? 0);
  const enrich = flow.data?.steps?.find((s) => s.step === 'enrich');
  const crawlStep = flow.data?.steps?.find((s) => s.step === 'crawl');
  const filter = (patch) => setParams({ money: undefined, gap: undefined, unmapped: undefined, tracked: undefined, cursor: undefined, ...patch });
  // Owner 2026-10-19: Track on every row, with Undo; the row then says what tracking found (trackedLabel).
  // CVL-482 3.6 (owner Q8): Instant — "Search tracked" with Undo, the row then reads Tracked; a refusal is the room's
  // banner with the real reason (it was a toast). Through roomAction, so a Free account at its limit still gets the
  // re-offer toast (CVL-388 S36b) instead of a plain refusal.
  const trackOne = async (keyword) => {
    const r = await roomAction('track-keywords', ws, { keywords: [keyword], market: params.market });
    if (!r.ok) return sayRefusal(`track “${keyword}”`, r);
    const again = () => refreshAfter('track-keywords', ws);
    toast(A.searchTracked, () => roomAction('untrack-keywords', ws, { keywords: [keyword], market: params.market }).then(again));
    again();
    return true;
  };

  const each = (action, body) => (keywords) => Promise.all(keywords.map((k) => roomAction(action, ws, { keyword: k, market: params.market, ...body })));
  // CVL-482 3.6 (owner Q8): each bulk press says what it did in at most 3 words, with Undo; a refusal is the banner.
  const BULK = {
    track: { action: 'track-keywords', run: (k) => roomAction('track-keywords', ws, { keywords: k, market: params.market }), undo: (k) => roomAction('untrack-keywords', ws, { keywords: k, market: params.market }), words: (n) => (n === 1 ? A.searchTracked : A.searchesTracked), what: (n) => `track ${countOf(n, 'keyword')}` },
    notMoney: { action: 'set-keyword-money', run: each('set-keyword-money', { money: false }), undo: each('set-keyword-money', { money: true }), words: () => A.markedNotMoney, what: (n) => `mark ${countOf(n, 'keyword')} as not money` },
    money: { action: 'set-keyword-money', run: each('set-keyword-money', { money: true }), undo: each('set-keyword-money', { money: false }), words: () => A.markedMoney, what: (n) => `mark ${countOf(n, 'keyword')} as money` },
  };
  // CVL-532: Add to Content briefs starts each brief too (briefAdds.jsx): it asks first, shows its progress, says every refusal.
  const adds = useBriefAdds(ws, { market: params.market, toast, onDone: () => setSelected(new Set()) });
  const onBulk = async (kind) => {
    if (kind === 'opportunity') return adds.run([...selected]);
    const keywords = [...selected];
    const out = await BULK[kind].run(keywords);
    const failed = [out].flat().find((r) => !r.ok);
    if (failed) return sayRefusal(BULK[kind].what(keywords.length), failed);
    // L5: read again only what this action changed (ROOM_WRITES), not every read on the screen.
    const again = () => refreshAfter(BULK[kind].action, ws);
    toast(BULK[kind].words(keywords.length), () => BULK[kind].undo(keywords).then(again));
    setSelected(new Set());
    again();
  };

  const retry = async () => {
    const r = await roomAction('run-flow', ws, { fromStep: 'enrich' });
    // A run already going answers a bare run_active: said in the room's words, not "Nothing changed".
    const refused = r.body?.error === 'run_active' ? { ...r, reason: A.stepsRunning } : startRefusal(r);
    // run-flow is not in ROOM_WRITES, so this reads every room read in `ws` again (the step's state and what it wrote).
    refreshAfter('run-flow', ws);
    return refused ? sayRefusal('run the Keywords step again', refused) : true;
  };

  const gscDates = rows.filter((r) => (r.sources ?? []).includes('gsc') && r.gscDate).map((r) => r.gscDate).sort();
  const lastGsc = gscDates.at(-1);
  // QA-053: Reconnect only on a real connection failure; an old date is just how fresh the data is.
  const gsc = d?.gsc ?? null;
  const reconnect = gsc && gsc.status !== 'connected';
  const readFailed = gsc?.status === 'connected' && gsc.captureFailed;
  // CVL-482 live fix 2 and review e: an empty Search Console position says why, through the room's Search Console
  // states — with numbers, this search has none yet; connected and waiting, or its first read failed, says so; else the
  // way to connect it, choose its property or reconnect it (the same connect flow as the card above).
  const gscNow = gscHealthState(gsc);
  const gscEmpty = gscNow === 'connected' ? <EmptyWord>{E.notInSearchConsole}</EmptyWord>
    : gscNow === 'waiting' ? <EmptyWord>{GSC_WAITING}</EmptyWord>
      : gscNow === 'capture-failed' ? <EmptyWord>{gsc.captureRefused ? GSC_REFUSED.title : E.gscReadFailed}</EmptyWord>
        : <Link href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`} onClick={(e) => e.stopPropagation()} sx={{ fontSize: 12 }}>{GSC_WORDS[gscNow]?.button ?? GSC_WORDS['not-connected'].button}</Link>;

  return (
    <>
      <RoomHeader
        title="Keywords"
        tip={VIEW_TIPS.keywords}
        status={enrich ? <Pill tone={enrich.status === 'done' ? 'success' : enrich.status === 'failed' ? 'error' : enrich.status === 'waiting-for-cap' ? 'warning' : 'info'}>{enrich.status === 'waiting-for-cap' ? DL.pill : `Keywords step: ${enrich.status.replace('-', ' ')}`}</Pill> : null}
        meta={`${fmtNum(keywordCount)} keywords${tiles.headings ? ` · ${fmtNum(tiles.headings)} page headings` : ''} · ${fmtNum(tiles.money ?? 0)} money${d?.refreshedAt ? ` · search data refreshed ${fmtDate(d.refreshedAt)}` : ''}${lastGsc ? ` · Search Console data up to ${fmtDate(lastGsc)}, refreshed at the next SEO run` : ''}`}
        actions={<>
          <Button size="small" variant="outlined" href={exportHref('keywords', ws, query)}>Export</Button>
          <Button size="small" variant="contained" onClick={() => setAdding(true)}>+ Add keywords</Button>
        </>}
      />
      {/* CVL-388 S38: the count by + Add keywords, and at the limit the next step. */}
      <KeywordLimit ws={ws} />
      {/* CVL-482 3.6 (owner Q8): Retry is Long — "Starting…" on the press, a refusal said in the banner (it used to be
          dropped), then the step's waiting card below while it runs. */}
      {enrich?.status === 'failed' ? <StateCard kind="failed" title={`Keywords step failed: ${enrich.reason ?? 'it stopped'}`} text="Earlier keywords are kept below." action={<ActionButton kind="long" variant="contained" label="Retry" run={retry} />} /> : null}
      {enrich && ['queued', 'running'].includes(enrich.status) ? (
        <WaitingCard title={A.keywordsTitle} leave={false} steps={[
          { key: 'sent', label: A.keywordsSent, state: 'done' },
          { key: 'reading', label: A.keywordsReading, state: 'now' },
          { key: 'done', label: A.keywordsDone, state: 'todo' },
        ]} />
      ) : null}
      {d?.waitingForCap ? <StateCard kind="cap" title={DL.atLimitTitle} text={`${DL.used_up} Volumes and difficulty for new keywords arrive with the next daily refresh. ${DL.storedStill}`} /> : null}
      {reconnect ? (gsc.status === 'needs_reauth'
        ? <StateCard kind="waiting" title="Search Console needs reconnecting." text="Google stopped accepting the connection, so new search data cannot be read until you reconnect it." action={<Button href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>Reconnect</Button>} />
        : <StateCard kind="waiting" title="Search Console is disconnected." text="Connect it again to read new search data." action={<Button href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>Connect</Button>} />) : null}
      {/* CVL-1019: Google refused the connected account on this property: the reason and the next step, never "the
          connection is fine". The same Reconnect as a refused token above. */}
      {readFailed && gsc.captureRefused ? <StateCard kind="waiting" title={GSC_REFUSED.title} text={GSC_REFUSED.text} action={<Button href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>Reconnect</Button>} /> : null}
      {readFailed && !gsc.captureRefused ? <StateCard kind="waiting" title={`Search Console's last daily read${gsc.lastAttemptAt ? ` on ${fmtDate(gsc.lastAttemptAt)}` : ''} did not finish.`} text="The connection is fine. It tries again at the next daily read; the keywords keep their last data until then." /> : null}
      <StatStrip tiles={[
        { label: 'All', value: fmtNum(keywordCount), onClick: () => filter({}), active: !params.money && !params.gap && !params.unmapped && !params.tracked },
        { label: TW.tracked, value: fmtNum(tiles.tracked ?? 0), onClick: () => filter({ tracked: '1' }), active: params.tracked === '1' },
        { label: 'Money', value: fmtNum(tiles.money ?? 0), onClick: () => filter({ money: '1' }), active: params.money === '1' },
        { label: 'Not mapped', value: fmtNum(tiles.unmapped ?? 0), onClick: () => filter({ unmapped: '1' }), active: params.unmapped === '1' },
        { label: 'Gaps', value: fmtNum(tiles.gaps ?? 0), onClick: () => filter({ gap: '1' }), active: params.gap === '1', caption: 'Google shows a page for a search it does not target' },
      ]} />
      {/* CVL-482 3.6: only with no filter at all; a filter with no match is not "before the first crawl". */}
      {!kw.loading && rows.length === 0 && !tiles.headings && !['q', 'src', 'intent', 'pg', 'money', 'gap', 'unmapped', 'tracked'].some((k) => params[k]) ? (
        <StateCard kind="waiting"
          title={crawlStep?.status === 'running' ? `Keywords appear after the first crawl — running now, ${fmtNum(crawlStep.counts?.pages ?? 0)} pages read so far.` : 'Keywords appear after the first crawl.'}
          action={<><CrawlButton crawl={crawl} /><CrawlPrice maxPages={room?.context?.crawlMaxPages} pagesLeft={room?.pagesLeft ?? null} /></>} />
      ) : null}
      <ContentCard label="Keywords"
        toolbar={<>
          <TextField select size="small" label="Source" value={params.src ?? ''} onChange={(e) => setParams({ src: e.target.value || undefined, cursor: undefined })} sx={{ minWidth: 130, ...FIELD_SX }}>
            <MenuItem value="">All</MenuItem>
            {['crawl', 'gsc', 'search'].map((s) => <MenuItem key={s} value={s}>{SOURCE_WORDS[s]}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="Intent" value={params.intent ?? ''} onChange={(e) => setParams({ intent: e.target.value || undefined, cursor: undefined })} sx={{ minWidth: 130, ...FIELD_SX }}>
            <MenuItem value="">All</MenuItem>
            {Object.entries(INTENT_WORDS).map(([k, v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
          </TextField>
          <TextField size="small" label="Page" placeholder="https://…" defaultValue={params.pg ?? ''} onKeyDown={(e) => { if (e.key === 'Enter') setParams({ pg: e.target.value || undefined, cursor: undefined }); }} sx={{ minWidth: 220, ...FIELD_SX }} />
          <TextField size="small" label="Search" defaultValue={params.q ?? ''} onKeyDown={(e) => { if (e.key === 'Enter') setParams({ q: e.target.value || undefined, cursor: undefined }); }} sx={{ flexGrow: 1, minWidth: 160, ...FIELD_SX }} />
        </>}>
        <RoomTable
          caption="Keywords" rowKey="keyword" loading={kw.loading} rows={rows.map((r) => ({ ...r, dim: !r.money }))}
          onRowClick={(r) => go('keyword', { kw: r.keyword })}
          sort={sort} onSort={(key) => setParams({ sort: key, cursor: undefined })}
          selected={selected} onSelect={setSelected}
          bulk={<>
            {BULK_KINDS.map((kind, i) => <ActionButton key={kind} kind="instant" variant="text" label={kind === 'opportunity' ? adds.label ?? BULK_LABELS[i] : BULK_LABELS[i]} disabled={adds.busy} run={() => onBulk(kind)} />)}
          </>}
          footer={{ ...pageOf(params.cursor, rows.length, d?.next), total: null, onPrev: () => setParams({ cursor: cursorAt(params.cursor, -1) }), onNext: () => setParams({ cursor: d?.next }) }}
          columns={[
            { key: 'keyword', label: 'Keyword', width: '18%', title: (r) => r.keyword },
            // Owner 2026-10-19: Track is on every row, not behind a checkbox; a tracked row says what tracking found.
            { key: 'track', label: TW.tracked, width: 190, phone: true, render: (r) => (r.tracked
              ? <Pill tone="success">{trackedLabel(r)}</Pill>
              : <ActionButton kind="instant" label={TW.track} run={() => trackOne(r.keyword)} />) },
            { key: 'page', label: 'Page', width: '20%', render: (r) => (r.gapQuery ? `Shown for "${r.gapQuery}"` : r.pageUrl ? pathOf(r.pageUrl) : <EmptyWord>{E.noPageYet}</EmptyWord>), title: (r) => r.pageUrl ?? 'no page targets this yet', phone: true },
            // Review i: a row naming no source the room knows says so (it was a blank cell).
            { key: 'sources', label: 'Source', width: 150, render: (r) => { const named = (r.sources ?? []).filter((s) => SOURCE_WORDS[s]); return named.length ? named.map((s) => <Pill key={s}>{SOURCE_WORDS[s]}</Pill>) : <EmptyWord>{E.noSource}</EmptyWord>; }, tip: 'Where this keyword came from: the crawl of your pages, Search Console, or search data.' },
            { key: 'volume', label: 'Vol', sortKey: 'volume', align: 'right', width: 80, render: (r) => (r.volume == null ? <EmptyWord>{E.noVolumeYet}</EmptyWord> : Number(r.volume) > 0 ? fmtVol(r.volume) : '0'), tip: `Average monthly searches in this market. “${E.noVolumeYet}” means none was reported — not zero.`, phone: true },
            { key: 'difficulty', label: TW.howHard, sortKey: 'difficulty', align: 'right', width: 130, render: (r) => (r.difficulty == null ? <EmptyWord>{E.noDifficultyYet}</EmptyWord> : <Pill tone={difficultyTone(r.difficulty)}>{howHardLabel(r.difficulty)}</Pill>), tip: 'How hard the top results are to outrank, 0–100 (estimated): easy under 30, medium to 60, hard above.' },
            { key: 'position', label: 'Position', sortKey: 'position', align: 'right', width: 130, render: (r) => positionCell(r), tip: checksTip(d?.schedule) },
            { key: 'gscAvgPosition', label: TW.gscPosition, align: 'right', width: 200, render: (r) => (r.gscAvgPosition != null ? r.gscAvgPosition.toFixed(1) : gscEmpty), tip: 'Search Console’s own average position over 28 days, never mixed into tracked ranks.' },
          ]}
        />
      </ContentCard>
      {heads.data?.rows?.length || params.hc ? (
        <ContentCard label="Your page headings">
          <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>From your page titles and headings, not yet checked against searches.</Typography>
          <RoomTable caption="Your page headings" rowKey="keyword" rows={heads.data?.rows ?? []} loading={heads.loading} onRowClick={(r) => go('keyword', { kw: r.keyword })}
            footer={{ ...pageOf(params.hc, heads.data?.rows?.length ?? 0, heads.data?.next), total: null, onPrev: () => setParams({ hc: cursorAt(params.hc, -1) }), onNext: () => setParams({ hc: heads.data?.next }) }}
            columns={[
              { key: 'keyword', label: 'Heading', width: '50%', title: (r) => r.keyword },
              { key: 'page', label: 'Page', render: (r) => (r.pageUrl ? pathOf(r.pageUrl) : <EmptyWord>{E.noPageYet}</EmptyWord>), title: (r) => r.pageUrl ?? '', phone: true },
            ]} />
        </ContentCard>
      ) : null}
      {adds.dialog}
      <AddKeywords open={adding} onClose={() => setAdding(false)} onAdd={async (keywords, pageUrl) => {
        // Owner 2026-10-19: "+ Add keywords" means the same here and on Rankings: added AND tracked (free first check).
        // CVL-482 3.6 (owner Q8): Short — "Saving…", then the tick, then the dialog closes; a refusal closes it and
        // the room's banner says the real reason (it used to be a toast, "Nothing changed" at a plan's cap).
        const r = await roomAction('add-keywords', ws, { keywords, pageUrl: pageUrl || undefined, market: params.market });
        const t = r.ok ? await roomAction('track-keywords', ws, { keywords: keywords.map((k) => k.toLowerCase()), market: params.market }) : r;
        refreshAfter('add-keywords', ws);
        refreshAfter('track-keywords', ws);
        if (!t.ok) { setAdding(false); return sayRefusal(`add ${countOf(keywords.length, 'keyword')}`, t); }
        toast(`Added and tracking ${countOf(keywords.length, 'keyword')}`);
        setTimeout(() => setAdding(false), DONE_MS);
        return true;
      }} />
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>Brand searches and searches unrelated to their page are not counted as money keywords.</Typography>
    </>
  );
}

Keywords.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object, tick: PropTypes.number, refresh: PropTypes.func,
  go: PropTypes.func.isRequired, setParams: PropTypes.func.isRequired, toast: PropTypes.func.isRequired,
};

function AddKeywords({ open, onClose, onAdd }) {
  const [text, setText] = React.useState('');
  const [page, setPage] = React.useState('');
  const keywords = text.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Add keywords</DialogTitle>
      <DialogContent>
        <TextField label="One per line" multiline minRows={5} fullWidth value={text} onChange={(e) => setText(e.target.value)} sx={{ mt: 1 }} />
        <TextField label="Target page (optional)" placeholder="https://…" fullWidth value={page} onChange={(e) => setPage(e.target.value)} sx={{ mt: 2 }} />
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{TW.addedAndTracked}</Typography>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <ActionButton kind="short" variant="contained" disabled={keywords.length === 0} label={`Add ${keywords.length || ''}`.trim()} doneLabel={A.added} run={() => onAdd(keywords, page)} />
      </DialogActions>
    </Dialog>
  );
}
AddKeywords.propTypes = { open: PropTypes.bool, onClose: PropTypes.func, onAdd: PropTypes.func };
