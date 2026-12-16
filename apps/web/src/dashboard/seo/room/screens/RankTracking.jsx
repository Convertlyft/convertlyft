import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { BarChart } from '@mui/x-charts/BarChart';
import { ContentCard, DeltaChip, EmptyWord, Pill, RoomHeader, RoomTable, RoomSkeleton, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { CHANGE_WORDS, difficultyTone, fmtDate, fmtNum, fmtTime, fmtVol, pathOf, rankLabel } from '../format';
import { TRACK_WORDS as TW, checksTip, howHardLabel } from '../trackWords';
import { exportHref, roomAction, roomEdit, sayRefusal, useRoomRead } from '../api';
import { cursorAt, offsetOf } from './paging';
import { getLocationLabel } from '../../locations';
import ConfirmDialog from '../ConfirmDialog';
import { EarlierChecks, FirstCheckNote, KeywordCell, neverFoundLine } from './rank/RankStates';
import KeywordLimit from '../../../components/upgrade/KeywordLimit';
import { SEO_ACTION as A, SEO_EMPTY as E, SEO_ROOM as W } from '../../../../../../../packages/db/src/owner-words';
import { ActionButton, TAP_SX, WaitingCard, startRefusal } from '../action';
import { AlsoTracked, Breakable, Position, bestOf, swapColumns } from './rank/RankColumns';

/** CVL-482 1.10 (owner Q4): why a row's Change or URL is empty, saying only what the row proves (review 10-26). */
export const emptyChange = (r) => (r.pending ? E.notReadYet : E.noPositionToCompare);
export const emptyUrl = (r) => (r.pending ? E.notReadYet : r.position == null ? E.noPageFound : E.noPageRecorded);

export { bestOf, swapColumns };

// An inert sort: no column is the active one (these lists keep the server's order).
const NO_SORT = { key: '__none__', dir: 'desc' };

/**
 * CVL-482 1.10 (owner Q4): a rival's cell says why it has no position: how deep the check read when the rival was not
 * in it, or "not read yet" (hover: the next check) when no check stored rival positions for this search.
 */
function rivalCell(r, dom, nextCheck) {
  const p = r.rivals?.[dom];
  // CVL-482 3.2: a position opens the page that ranked there; the row's best is highlighted.
  if (p != null) return <Position value={p} url={r.rivalUrls?.[dom] ?? null} best={p === bestOf(r)} />;
  if (r.rivalsCheckedTo) return <EmptyWord>{r.rivalsCheckedTo >= 100 ? E.notInTop100 : E.beyondTop10}</EmptyWord>;
  const next = r.nextCheckAt ?? nextCheck;
  return <EmptyWord title={next ? E.readNext.replace('{date}', fmtDate(next)) : undefined}>{E.notReadYet}</EmptyWord>;
}

/**
 * SEO room rebuild (PRD §8) — Rank tracking: tracked searches with your
 * position and each used rival's position FROM THE SAME CHECK, bands over time,
 * movement versus 28 days before. Every row says its location and device in the
 * header; Search Console's average position is labelled as such, never merged.
 */

// CVL-388 S1: past10 = left the top 10, not read deeper yet (no weekly check since).
export const BAND_LABELS = { b1_3: '1–3', b4_10: '4–10', b11_50: '11–50', b51_100: '51–100', past10: 'Past 10, not checked deeper', out: 'Not in 100' };
const PERIODS = [['30d', '30d'], ['90d', '90d'], ['all', 'All']];


/** Header meta: location · city · device · schedule · next check · last. */
export function rankMeta(meta = {}) {
  return [
    meta.location ?? (meta.locationCode ? getLocationLabel(meta.locationCode) : null),
    meta.city,
    meta.device ? meta.device[0].toUpperCase() + meta.device.slice(1) : null,
    meta.schedule ? `checked ${meta.schedule}` : null,
    meta.nextCheck && !meta.firstCheck ? `next check ${fmtDate(meta.nextCheck)}` : null,
    meta.lastCheck ? `last ${fmtDate(meta.lastCheck)}` : null,
  ].filter(Boolean).join(' · ');
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The words of the Check now confirm. CVL-388 S2: free on every plan, once a day per search, top 10.
 */
export function checkNowCopy(quote, meta = {}) {
  const where = [meta.location, meta.device].filter(Boolean).join(', ');
  return {
    title: `Check ${plural(quote.keywords, 'keyword', 'keywords')} now?`,
    text: `This checks where the site ranks in the top 10${where ? ` in ${where}` : ''} today instead of waiting for the next scheduled check. ` +
      'It is free, once a day: a keyword already checked today is not checked again. ' +
      'Anyone with the Tasks & recommendations right can run it. ' +
      'The new positions show here as they come in, usually within minutes.',
    confirm: 'Check now',
  };
}

// CVL-388 S1: a position from the weekly check says so under it, inside the column's width.
const weekly = (value, title) => (
  <Box component="span" title={title} sx={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end' }}>
    {value}<Typography component="span" variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>2-week check</Typography>
  </Box>
);

export default function RankTracking({ ws, params = {}, tick, refresh, go, setParams, toast }) {
  const period = ['90d', 'all'].includes(params.period) ? params.period : '30d';
  // CVL-482 3.2: `cols` (the owner's swap) picks the 5 competitor columns; the URL keeps it across a reload.
  const { data, loading } = useRoomRead('rank', ws, { room: 1, market: params.market, period, cursor: params.cursor, cols: params.cols }, tick);
  const [adding, setAdding] = React.useState(false);
  const [removing, setRemoving] = React.useState(null);
  const [confirming, setConfirming] = React.useState(false);
  // CVL-388 S2: a check still running shows on its rows (checkingSince, from the stored check), and
  // the room re-reads once a minute until every one has landed.
  const running = (data?.rows ?? []).filter((r) => r.checkingSince);
  // CVL-482 1.11: the most searches seen checking at once in this run, so the card can count the ones that landed.
  const peak = React.useRef(0);
  peak.current = running.length ? Math.max(peak.current, running.length) : 0;
  React.useEffect(() => {
    if (!running.length) return undefined;
    // pp968: no re-read while the tab is hidden (as the crawl screen); it catches up when shown again.
    const id = setInterval(() => { if (document.visibilityState !== 'hidden') refresh(); }, 60_000);
    return () => clearInterval(id);
  }, [running.length, refresh]);
  if (loading && !data) return <RoomSkeleton />;
  const d = data ?? {};
  const rows = d.rows ?? [];
  const rivals = d.rivals ?? [];
  // L8: rows come and go at once (a new one says "waiting for first check", as the server's own
  // first answer does); Undo sends the reverse.
  const rankRows = (fn) => ({ rank: (x) => ({ ...x, rows: fn(x.rows ?? []) }) });
  const tracking = (on, keywords, message, put = keywords.map((keyword) => ({ keyword, pending: true }))) => ({
    action: on ? 'track-keywords' : 'untrack-keywords',
    body: { keywords, market: params.market },
    message,
    what: `${on ? 'track' : 'stop tracking'} ${keywords.length === 1 ? `“${keywords[0]}”` : `${keywords.length} keywords`}`,
    patch: rankRows(on
      ? (list) => [...put.filter((p) => !list.some((r) => r.keyword === p.keyword)), ...list]
      : (list) => list.filter((r) => !keywords.includes(r.keyword))),
  });
  // CVL-482 1.11 (owner Q8): Instant — the rows show at once, a toast of at most 3 words with Undo.
  const add = (keywords) => {
    setAdding(false);
    return roomEdit(ws, { ...tracking(true, keywords, keywords.length === 1 ? A.searchTracked : A.searchesTracked), back: tracking(false, keywords, A.trackingStopped) });
  };
  // Touch-ups #10: a keyword never found is offered for removal; the owner decides, nothing is auto-deleted.
  const remove = () => {
    const row = removing;
    setRemoving(null);
    return roomEdit(ws, {
      ...tracking(false, [row.keyword], A.trackingStopped),
      back: tracking(true, [row.keyword], A.searchTracked, [row]),
    });
  };
  // CVL-482 3.2: with competitor columns (up to 5) the others narrow, so all fit at 1440 without cutting a name off.
  const w = (wide, narrow) => (rivals.length ? narrow : wide);
  const columns = [
    { key: 'keyword', label: 'Keyword', width: w('24%', '17%'), render: (r) => <KeywordCell row={r} /> },
    { key: 'position', label: 'You', align: 'right', width: w('12%', '11%'), phone: true, title: (r) => (r.gscAvgPosition == null ? undefined : `avg. position (Search Console, 28d): ${r.gscAvgPosition}`), tip: checksTip(d.meta?.schedule), render: (r) => {
      const at = r.pending ? <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{rankLabel(r)}</Typography> : r.position == null && r.checkedTo ? weekly(r.checkedTo >= 100 ? E.notInTop100 : `not in top ${r.checkedTo}`, 'The weekly check reads positions 11–100') : r.position == null ? (Number(r.notFoundInTop) >= 100 || r.monthly ? E.notInTop100 : E.beyondTop10) : r.from === 'weekly' ? weekly(<Position value={r.position} url={r.url} best={r.position === bestOf(r)} />, 'From the weekly check of positions 11–100') : <Position value={r.position} url={r.url} best={r.position === bestOf(r)} />;
      // CVL-399 #10c: seen on this check only, after a check that missed it: the next check confirms it or not.
      if (r.unconfirmed && !r.checkingSince) return <Box component="span" title="Seen on this check only; the check before did not find it. The next check confirms it." sx={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end' }}>{at}<Typography component="span" variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>unconfirmed</Typography></Box>;
      // Spans, not a Stack: on the phone card this cell sits inside a <p>.
      return r.checkingSince ? <Box component="span" sx={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end' }}>{at}<Typography component="span" variant="caption" title={`Checking since ${r.checkingAt ?? fmtTime(r.checkingSince)}`} sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>checking…</Typography></Box> : at;
    } },
    { key: 'delta', label: TW.changeColumn, align: 'right', width: w('13%', '10%'), phone: true, tip: 'Places moved: a top-10 position against the check about 28 days earlier, a weekly position against the previous weekly check.', render: (r) => (r.change ? <Pill tone={r.change === 'entered_top100' ? 'success' : 'error'}>{CHANGE_WORDS[r.change]}</Pill> : r.delta == null ? <EmptyWord>{emptyChange(r)}</EmptyWord> : <DeltaChip delta={r.delta} />) },
    { key: 'url', label: 'URL', width: w('12%', '10%'), title: (r) => r.url ?? '', render: (r) => (r.url ? pathOf(r.url) : <EmptyWord>{emptyUrl(r)}</EmptyWord>) },
    { key: 'volume', label: 'Vol', align: 'right', width: '7%', phone: true, tip: 'Average monthly searches in this market.', render: (r) => (r.volume == null ? <EmptyWord>{E.noVolumeYet}</EmptyWord> : Number(r.volume) > 0 ? fmtVol(r.volume) : '0') },
    { key: 'difficulty', label: TW.howHard, align: 'right', width: w('9%', '10%'), wrap: rivals.length > 0, tip: 'How hard the top results are to outrank, 0–100 (estimated): easy under 30, medium to 60, hard above.', render: (r) => (r.difficulty == null ? <EmptyWord>{E.noDifficultyYet}</EmptyWord> : <Pill tone={difficultyTone(r.difficulty)}>{howHardLabel(r.difficulty)}</Pill>) },
    ...(rivals.length
      ? rivals.map((dom) => ({ key: `rival:${dom}`, label: <Box component="span" sx={{ textTransform: 'none', letterSpacing: 0 }}><Breakable text={dom.replace(/^www\./, '')} /></Box>, headTitle: dom, align: 'right', wrap: true, width: `${Math.floor(350 / rivals.length) / 10}%`, tip: (d.rivalsNotSeen ?? []).includes(dom) ? `${dom}: ${W.addedNotSeen}.` : `${dom}'s position on the same check date as yours.`, render: (r) => rivalCell(r, dom, d.meta?.nextCheck) }))
      : [{ key: 'rivals', label: 'Rivals', width: '14%', render: () => <Typography variant="caption" sx={{ color: 'text.secondary' }}>none yet — see Competitors</Typography> }]),
  ];
  // CVL-482 1.11 (owner Q8): Long — the press shows at once; while positions land the waiting card below names the
  // steps and the site's usual time; a refusal is the room's banner, a 200 that refused (not tracked here) too.
  // CVL-482 3.6: the dialog's Check now is the Long button itself ("Starting…" on the press); it closes on the answer.
  const checkNow = async () => {
    const q = d.checkNow;
    const r = await roomAction('run-rank-now', ws, { location_code: q.locationCode, language_code: q.languageCode, device: q.device });
    setConfirming(false);
    const refused = startRefusal(r); // a 200 that did not start still says why (its reason, note, or checkNotStarted)
    if (refused) sayRefusal('check now', refused);
    else if (r.body?.note) toast(r.body.note);
    refresh();
    return !refused;
  };
  const offset = offsetOf(params.cursor);
  // CVL-482 3.2 (owner Q8): Instant — the site takes the last column's place at once (URL), a toast with Undo.
  const swap = (site) => {
    const before = params.cols;
    setParams({ cols: swapColumns(rivals, site).join(',') });
    toast(A.columnSwapped, () => setParams({ cols: before }));
  };
  return (
    <>
      <RoomHeader
        title={TW.menuRankings}
        tip={VIEW_TIPS.rank}
        meta={rankMeta(d.meta)}
        actions={(
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
            {/* Owner 2026-10-19: one bold button per screen — Check now; the others outlined. */}
            {/* CVL-482 3.6: it opens Settings on "Site & market" (markets, country, device): said as such, not "Configure". */}
            <Button variant="outlined" onClick={() => go('settings', { tab: 'site' })}>{W.countryDevices}</Button>
            {d.checkNow ? <Button variant="contained" onClick={() => setConfirming(true)} disabled={running.length > 0} sx={TAP_SX}>{running.length > 0 ? 'Checking…' : 'Check now'}</Button> : null}
            <Button variant={d.checkNow ? 'outlined' : 'contained'} onClick={() => setAdding(true)} sx={TAP_SX}>+ Add keywords</Button>
          </Stack>
        )}
      />
      {/* CVL-388 S38: the count by + Add keywords, and at the limit the next step. */}
      <KeywordLimit ws={ws} />
      <FirstCheckNote meta={d.meta} />
      {running.length ? (
        <>
          {/* CVL-482 1.11: Check now's waiting card — sent, positions coming in (rows still checking), all in. */}
          <WaitingCard title={A.checkingTitle.replace('{n}', fmtNum(peak.current))} usualMinutes={d.checkNow?.usualMinutes ?? null} leave={false}
            steps={[
              { key: 'sent', label: A.checkSent, state: 'done' },
              { key: 'landing', label: A.checkLanding.replace('{done}', fmtNum(peak.current - running.length)).replace('{n}', fmtNum(peak.current)), state: 'now' },
              { key: 'done', label: A.checkDone, state: 'todo' },
            ]} />
          <Typography role="status" variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
            Checking {running.length === 1 ? '1 keyword' : `${running.length} keywords`} since {[...running].sort((a, b) => a.checkingSince.localeCompare(b.checkingSince))[0].checkingAt ?? fmtTime(running[0].checkingSince)}. The new positions show here as they come in.
          </Typography>
        </>
      ) : null}
      {rows.length === 0 ? (
        <StateCard
          kind="waiting"
          title="Track your first keywords"
          text="Tracked searches are checked on this market's schedule, with your rivals' positions from the same check."
          action={(
            <Stack direction="row" spacing={1}>
              <Button variant="contained" onClick={() => setAdding(true)}>Add keywords</Button>
              <Button variant="contained" onClick={() => go('keywords')}>Pick from Keywords</Button>
            </Stack>
          )}
        />
      ) : (
        <>
          <ContentCard
            label="Position distribution"
            right={(
              <ToggleButtonGroup size="small" exclusive value={period} onChange={(_, v) => v && setParams({ period: v === '30d' ? undefined : v, cursor: undefined })} aria-label="Period" sx={{ my: 0.5 }}>
                {PERIODS.map(([v, l]) => <ToggleButton key={v} value={v}>{l}</ToggleButton>)}
              </ToggleButtonGroup>
            )}
            tabs={[{ value: 'dist', label: 'Position distribution' }]}
            tab="dist"
          >
            <Distribution series={d.bandsSeries ?? []} checks={d.checks ?? 0} nextCheck={d.meta?.nextCheck} />
          </ContentCard>
          <ContentCard
            label="Tracked keywords"
            toolbar={(
              <>
                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                  {fmtNum(d.total ?? rows.length)} keywords
                  {(d.rivalsNotSeen ?? []).length ? <Typography component="span" variant="caption" data-testid="rivals-not-seen" sx={{ color: 'text.secondary', ml: 1, whiteSpace: 'normal' }}>· {d.rivalsNotSeen.join(', ')}: {W.addedNotSeen}</Typography> : null}
                  {d.rivalsPending ? <Typography component="span" variant="caption" sx={{ color: 'text.secondary', ml: 1 }}>· Rival positions arrive with the next check{d.meta?.nextCheck ? ` (${fmtDate(d.meta.nextCheck)})` : ''}</Typography> : null}
                </Typography>
                <Button size="small" variant="outlined" href={exportHref('rank', ws, { room: 1, market: params.market, period })}>Export</Button>
              </>
            )}
          >
            {rivals.length ? (
              <Typography variant="caption" component="p" data-how-picked="" sx={{ px: 2, pt: 1, m: 0, color: 'text.secondary', overflowWrap: 'anywhere' }}>
                {E.howPicked}{d.rivalsScoredAt ? ` · ${E.scored.replace('{date}', fmtDate(d.rivalsScoredAt))}` : ''}
              </Typography>
            ) : null}
            <RoomTable sort={NO_SORT}
              caption="Tracked keywords"
              columns={columns}
              rows={rows}
              rowKey="keyword"
              onRowClick={(r) => go('keyword', { kw: r.keyword })}
              // CVL-482 1.11: on a phone "Remove keyword" sits in the card's "⋯" menu (the inline button was cut off); CVL-763
              // follow-up (UX review a2#4): on a computer too, never a red button on every row.
              rowMenu={(r) => (r.neverFound ? [{ label: 'Remove keyword', onClick: () => setRemoving(r) }] : [])}
              rowMenuDesktop
              footer={{ offset, shown: rows.length, total: d.total ?? null, hasPrev: Boolean(params.cursor), hasNext: Boolean(d.next), onPrev: () => setParams({ cursor: cursorAt(params.cursor, -1) }), onNext: () => setParams({ cursor: d.next }) }}
              // CVL-482 3.2: on a phone card the competitors' positions sit under the figures, the best highlighted.
              phoneTag={(r) => (rivals.some((dom) => r.rivals?.[dom] != null) ? (
                <Typography variant="caption" component="div" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                  {rivals.filter((dom) => r.rivals?.[dom] != null).map((dom, i) => <React.Fragment key={dom}>{i ? ' · ' : ''}{dom} <Position value={r.rivals[dom]} best={r.rivals[dom] === bestOf(r)} /></React.Fragment>)}
                </Typography>
              ) : null)}
            />
            <AlsoTracked sites={d.alsoTracked ?? []} columns={rivals} onSwap={swap} />
          </ContentCard>
        </>
      )}
      <EarlierChecks earlier={d.earlier} />
      <ConfirmDialog
        open={Boolean(removing)}
        title={`Stop tracking "${removing?.keyword ?? ''}"?`}
        text={`${neverFoundLine(removing?.neverFound) ?? ''} Checks for it stop in this market. Past checks stay readable.`.trim()}
        confirmLabel="Remove keyword"
        onConfirm={remove}
        onClose={() => setRemoving(null)}
      />
      <AddDialog open={adding} onClose={() => setAdding(false)} onAdd={add} />
      {d.checkNow ? <CheckNowDialog open={confirming} copy={checkNowCopy(d.checkNow, d.meta)} onClose={() => setConfirming(false)} onConfirm={checkNow} /> : null}
    </>
  );
}
RankTracking.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object, tick: PropTypes.number, refresh: PropTypes.func, go: PropTypes.func,
  setParams: PropTypes.func, toast: PropTypes.func,
};

function CheckNowDialog({ open, copy, onClose, onConfirm }) {
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="rank-check-now-title">
      <DialogTitle id="rank-check-now-title">{copy.title}</DialogTitle>
      <DialogContent><Typography variant="body2">{copy.text}</Typography></DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <ActionButton kind="long" variant="contained" label={copy.confirm} run={onConfirm} />
      </DialogActions>
    </Dialog>
  );
}
CheckNowDialog.propTypes = { open: PropTypes.bool, copy: PropTypes.object.isRequired, onClose: PropTypes.func, onConfirm: PropTypes.func };

function Distribution({ series, checks, nextCheck }) {
  const theme = useTheme();
  const p = theme.palette;
  if (checks < 2) {
    return <Box sx={{ p: 2 }}><StateCard kind="waiting" title={`Trend fills in after the next check${nextCheck ? ` (${fmtDate(nextCheck)})` : ''}`} /></Box>;
  }
  const keys = Object.keys(BAND_LABELS);
  const colors = [p.success.main, p.info.main, p.warning.main, p.error.light ?? p.error.main, p.text.secondary, p.text.disabled];
  return (
    <Box sx={{ p: 1 }}>
      <BarChart
        height={220}
        xAxis={[{ data: series.map((s) => fmtDate(s.date)), scaleType: 'band' }]}
        series={keys.map((k, i) => ({ data: series.map((s) => s[k] ?? 0), label: BAND_LABELS[k], stack: 'bands', color: colors[i] }))}
      />
      {/* QA-073: hidden on a wrapper, not on the table: a table keeps its content width, past the phone's. */}
      <Box sx={visuallyHidden}>
        <table>
          <caption>Tracked keywords per position band, by check date</caption>
          <thead><tr><th scope="col">Date</th>{keys.map((k) => <th key={k} scope="col">{BAND_LABELS[k]}</th>)}</tr></thead>
          <tbody>{series.map((s) => <tr key={s.date}><th scope="row">{fmtDate(s.date)}</th>{keys.map((k) => <td key={k}>{s[k] ?? 0}</td>)}</tr>)}</tbody>
        </table>
      </Box>
    </Box>
  );
}
Distribution.propTypes = { series: PropTypes.array, checks: PropTypes.number, nextCheck: PropTypes.string };

function AddDialog({ open, onClose, onAdd }) {
  const [text, setText] = React.useState('');
  const list = [...new Set(text.split(/\n|,/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="add-tracked" fullWidth maxWidth="sm">
      <DialogTitle id="add-tracked">Add keywords to tracking</DialogTitle>
      <DialogContent>
        <TextField autoFocus fullWidth multiline minRows={5} label="One search per line" value={text} onChange={(e) => setText(e.target.value)} sx={{ mt: 1 }} />
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{list.length} to add. {TW.addedAndTracked}</Typography>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        {/* CVL-482 3.6 (owner Q8): Instant — the rows show at once with Undo; a refusal is the room's banner. */}
        <ActionButton kind="instant" variant="contained" disabled={list.length === 0} label="Track" run={() => { onAdd(list); setText(''); }} />
      </DialogActions>
    </Dialog>
  );
}
AddDialog.propTypes = { open: PropTypes.bool, onClose: PropTypes.func, onAdd: PropTypes.func };
