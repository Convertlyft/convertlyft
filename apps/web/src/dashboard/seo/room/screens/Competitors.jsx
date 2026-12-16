import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ContentCard, EmptyWord, Pill, RoomHeader, RoomTable, StateCard, TableSkeleton } from '../kit';
import { ZeroReason } from '../FirstRunStrip';
import { VIEW_TIPS } from '../tips';
import { LANE_WORDS, fmtDate, fmtNum, pathOf } from '../format';
import { exportHref, roomEdit, useRoomRead } from '../api';
import { getLocationLabel } from '../../locations';
import { cursorAt, offsetOf } from './paging';
import { DAILY_LIMIT as DL, SEO_ACTION as A, SEO_EMPTY as E, SEO_ROOM as W } from '../../../../../../../packages/db/src/owner-words';
import { ActionButton, TAP_SX } from '../action';
import { AuditCell, CompetitorAuditView } from './competitors/CompetitorAudit';

// An inert sort: no column is the active one (these lists keep the server's order).
const NO_SORT = { key: '__none__', dir: 'desc' };

/**
 * SEO room rebuild (PRD §6) — Competitors: who wins the searches this site
 * competes in, scored on money keywords only, labelled (business / authority /
 * directory / local), pin / dismiss with a 180-day expiry, the pages they rank
 * with, you vs them, and — for someone in two or more workspaces — the same
 * rivals across their sites.
 */
const TABS = [
  { value: 'domains', label: 'Domains' },
  { value: 'pages', label: 'Pages' },
  { value: 'local', label: 'Local' },
  { value: 'compare', label: 'You vs them' },
];
const METRIC_WORDS = {
  moneyRanked: 'Money keywords ranked', top3: 'Top 3', top10: 'Top 10', avgPositionShared: 'Avg. position (shared)',
};

/** CVL-482 1.4 (owner Q3, Q11): " · 3 of 5 used across your sites", the account's one competitors allowance; '' when not gated.
 *  3.3: and where — "(2 here, 1 on your other sites)", or "(all here)". */
export function allowanceWords(a) {
  if (!a || !Number.isFinite(a.limit)) return '';
  const used = ` · ${W.competitorsUsed.replace('{used}', fmtNum(a.used)).replace('{limit}', fmtNum(a.limit))}`;
  if (!Number.isFinite(a.here)) return used;
  const other = Math.max(0, a.used - a.here);
  return `${used} ${other ? W.competitorsWhere.replace('{here}', fmtNum(a.here)).replace('{other}', fmtNum(other)) : W.competitorsAllHere}`;
}

/**
 * CVL-482 3.3 (owner Q3, Q4): the Domains list is the tracked list. Tracked = pins and automatic picks; suggestions =
 * sites sharing 2+ of your buying searches; the rest sit behind "Show all"; a dismissed site leaves the list for
 * "Hidden (N)" (inventory #11: it used to stay in the list as "Hidden until …").
 */
export function groupRows(rows = []) {
  const g = { tracked: [], suggested: [], rest: [], hidden: [] };
  for (const r of rows) {
    if (r.state === 'dismissed') g.hidden.push(r);
    else if (r.state === 'pinned' || r.state === 'auto') g.tracked.push(r);
    else if ((r.sharedMoney ?? 0) >= 2) g.suggested.push(r);
    else g.rest.push(r);
  }
  return g;
}

/** "Hidden until …" date for a dismissal confirmed today. */
export function dismissUntil(now = new Date()) {
  return fmtDate(new Date(now.getTime() + 180 * 864e5).toISOString());
}

export default function Competitors({ ws, params = {}, tab, tick, setParams, go = null, room = {} }) {
  const market = params.market ?? undefined;
  const lane = ['authority', 'directory'].includes(params.lane) ? params.lane : 'business';
  const matrix = useRoomRead('agency-matrix', ws, { market }, tick);
  const clients = (matrix.data?.sites?.length ?? 0) >= 2;
  const tabs = clients ? [...TABS, { value: 'clients', label: 'Across clients' }] : TABS;
  const active = tabs.some((t) => t.value === tab) ? tab : 'domains';
  const readLane = active === 'local' ? 'local' : lane;
  // S3c: rivals the judgement model found are not in the same business stay out unless asked for.
  const [showHidden, setShowHidden] = React.useState(false);
  const list = useRoomRead('competitors', ws, { room: 1, lane: readLane, market, hidden: showHidden ? 1 : undefined }, tick);
  const [adding, setAdding] = React.useState(false);

  // L8: the row's state changes at once; Undo sets the state it had. CVL-482 1.11 (owner Q8): Instant — a toast of at
  // most 3 words with Undo; a refusal puts the row back and the room's banner says why.
  const setState = (domain, state, previous = 'none') => {
    const until = state === 'dismissed' ? new Date(Date.now() + 180 * 864e5).toISOString() : undefined;
    const edit = (to, message) => ({
      what: to === 'pinned' ? `pin ${domain}` : to === 'dismissed' ? `dismiss ${domain}` : `change ${domain}`,
      action: 'set-competitor-state',
      body: { domain, state: to, market },
      message,
      // CVL-482 3.6 (inventory: Add competitor was BROKEN): a site not in the list yet shows at once, pinned and "not
      // seen yet" (as the server's own placeholder row reads), instead of a toast about a row nobody can find.
      patch: { competitors: (d) => {
        const rows = d.rows ?? [];
        const known = rows.some((r) => r.domain === domain);
        const added = !known && to === 'pinned' ? [{ domain, label: 'business', score: null, sharedMoney: 0, ofMoney: d.basedOn ?? 0, top3: 0, state: 'pinned', used: true, notSeen: true, reason: W.addedNotSeen }] : [];
        return { ...d, rows: [...added, ...rows.map((r) => (r.domain === domain ? { ...r, state: to, ...(to === 'dismissed' ? { dismissUntil: until } : {}) } : r))] };
      } },
    });
    const words = state === 'pinned' ? A.competitorPinned : state === 'dismissed' ? A.competitorHidden : previous === 'dismissed' ? A.competitorBack : A.pinRemoved;
    return roomEdit(ws, { ...edit(state, words), back: edit(previous, A.competitorBack) });
  };

  const d = list.data;
  return (
    <>
      <RoomHeader
        title="Competitors"
        tip={VIEW_TIPS.competitors}
        meta={`${d?.market ? getLocationLabel(d.market) ?? `Market ${d.market}` : 'Primary market'} · based on ${fmtNum(d?.basedOn ?? 0)} money keywords ${d?.scoredAt ? ` · ${E.scored.replace('{date}', fmtDate(d.scoredAt))}` : ''}${allowanceWords(d?.allowance)}`}
        actions={(
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
            {/* CVL-482 3.6 (inventory: "missing Export"): the list as a CSV, the server's /seo/competitors/export. */}
            <Button variant="outlined" href={exportHref('competitors', ws, { room: 1, lane: readLane, market })} sx={TAP_SX}>Export</Button>
            <Button variant="contained" onClick={() => setAdding(true)} sx={TAP_SX}>+ Add competitor</Button>
          </Stack>
        )}
      />
      {/* CVL-461 S52: a competitor's audit, opened from its row (the read says whether the flag is on). */}
      {typeof params.audit === 'string' && params.audit ? <CompetitorAuditView ws={ws} crawlId={params.audit} onClose={() => setParams({ audit: undefined })} /> : null}
      {d?.waitingForCap ? <StateCard kind="cap" title={DL.atLimitTitle} text={`${DL.used_up} ${DL.storedStill}`} /> : null}
      <ContentCard tabs={tabs} tab={active} onTab={(v) => setParams({ tab: v, cursor: undefined })} label="Competitors">
        {active === 'domains' ? (
          <DomainsTab room={{ ws, tick, go }} data={d} loading={list.loading} lane={lane} onLane={(v) => setParams({ lane: v === 'business' ? undefined : v })} onState={setState} showHidden={showHidden} onShowHidden={setShowHidden}
            open={{ all: params.all === '1', dismissed: params.dismissed === '1' }} onOpen={(k, on) => setParams({ [k]: on ? '1' : undefined })}
            audit={{ ws, room, onOpen: (id) => setParams({ audit: id }) }} />
        ) : null}
        {active === 'local' ? <DomainsTab data={d} loading={list.loading} lane="local" onState={setState} /> : null}
        {active === 'pages' ? <PagesTab ws={ws} market={market} tick={tick} cursor={params.cursor} setParams={setParams} /> : null}
        {active === 'compare' ? <CompareTab ws={ws} market={market} tick={tick} /> : null}
        {active === 'clients' ? <ClientsTab data={matrix.data} /> : null}
      </ContentCard>
      <AddDialog open={adding} allowance={d?.allowance ?? null} onClose={() => setAdding(false)} onAdd={(domain) => { setAdding(false); return setState(domain, 'pinned'); }} />
    </>
  );
}
Competitors.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object, tab: PropTypes.string, tick: PropTypes.number,
  setParams: PropTypes.func, go: PropTypes.func, room: PropTypes.object,
};

/** The row's state tag: Pinned, Used (auto), Hidden until … (with when it comes back); none is a blank (1.10). */
export function StateTag({ row }) {
  const pinned = row.state === 'pinned';
  if (!(pinned || row.state === 'auto' || row.state === 'dismissed')) return null;
  return (
    <Pill tone={pinned ? 'info' : row.state === 'auto' ? 'success' : 'neutral'}
      title={row.state === 'dismissed' ? A.hiddenUntil.replace('{date}', fmtDate(row.dismissUntil)) : undefined}>
      {pinned ? 'Pinned' : row.state === 'auto' ? 'Used (auto)' : `Hidden until ${fmtDate(row.dismissUntil)}`}
    </Pill>
  );
}
StateTag.propTypes = { row: PropTypes.object.isRequired };

/** CVL-482 1.11: the row's actions, one list for the State cell (computer) and the "⋯" menu (phone). */
export function stateActions(row, lane, onState) {
  const pinned = row.state === 'pinned';
  return [
    pinned ? { label: 'Unpin', onClick: () => onState(row.domain, 'none', 'pinned') } : null,
    // CVL-482 3.6: a row with no state (null) is put back to 'none' by Undo — the server refuses a null state.
    !pinned && lane !== 'authority' && row.state !== 'dismissed' ? { label: 'Pin', onClick: () => onState(row.domain, 'pinned', row.state === 'auto' || !row.state ? 'none' : row.state) } : null,
    row.state !== 'dismissed' ? { label: 'Dismiss', onClick: () => onState(row.domain, 'dismissed', pinned ? 'pinned' : 'none') } : null,
    // CVL-482 3.3: a hidden site comes back into the list (Instant, Undo hides it again).
    row.state === 'dismissed' ? { label: A.showAgain, onClick: () => onState(row.domain, 'none', 'dismissed') } : null,
  ].filter(Boolean);
}

function StateCell({ row, lane, onState }) {
  const stop = (e) => e.stopPropagation();
  return (
    <Stack sx={{ alignItems: 'center' }} direction="row" spacing={0.5} onClick={stop}>
      {/* CVL-482 1.10 (owner Q4): no state is a blank cell; pins, auto and hidden stay as tags. */}
      <StateTag row={row} />
      {/* CVL-482 1.11 (owner Q8): Instant — the row changes at once; Undo in the toast (Dismiss used to ask first). */}
      {stateActions(row, lane, onState).map((a) => <ActionButton key={a.label} kind="instant" variant="text" label={a.label} run={a.onClick} />)}
    </Stack>
  );
}
StateCell.propTypes = { row: PropTypes.object.isRequired, lane: PropTypes.string, onState: PropTypes.func.isRequired };

function DomainsTab({ data, loading, lane, onLane = null, onState, showHidden = false, onShowHidden = null, audit = null, open = null, onOpen = null, room = null }) {
  if (loading && !data) return <TableSkeleton />;
  const counts = data?.laneCounts ?? {};
  const rows = data?.rows ?? [];
  const columns = [
    {
      key: 'domain', label: 'Domain', width: '34%', phone: false,
      render: (r) => (
        <Box sx={{ minWidth: 0 }}>
          <Stack sx={{ alignItems: 'center' }} direction="row" spacing={0.5}>
            {/* CVL-482 1.11, 3.5: the name and why wrap, never cut off with "…" (on a computer too). */}
            <Box component="span" sx={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>{r.domain}</Box>
            {r.label !== 'business' ? <Pill>{LANE_WORDS[r.label] ?? r.label}</Pill> : null}
          </Stack>
          {/* CVL-482 1.5: a site the owner added that no check has seen yet says so, wrapping rather than cut off. */}
          {r.notSeen ? <EmptyWord>{W.addedNotSeen}</EmptyWord>
            : <Typography variant="caption" component="div" title={`Why this list: ${r.reason}`} sx={{ color: 'text.secondary', whiteSpace: 'normal', display: { xs: 'block', sm: '-webkit-box' }, WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: { sm: 'hidden' } }}>Why this list: {r.reason}</Typography>}
        </Box>
      ),
    },
    { key: 'score', label: 'Score', align: 'right', width: '10%', phone: true, tip: 'Search volume × position weight, summed over your money keywords they rank on. A score, not a click count.', render: (r) => (r.notSeen ? <EmptyWord>{E.notReadYet}</EmptyWord> : r.score == null ? <EmptyWord>{E.noVolumeYet}</EmptyWord> : fmtNum(r.score)) },
    { key: 'shared', label: 'Shared money', align: 'right', width: '14%', phone: true, tip: 'Your money keywords they rank on, of all your money keywords.', render: (r) => `${fmtNum(r.sharedMoney)} of ${fmtNum(r.ofMoney)}` },
    { key: 'top3', label: 'Top 3', align: 'right', width: '8%', phone: true, tip: 'Money keywords where they rank 1–3.', render: (r) => fmtNum(r.top3) },
    // CVL-482 3.5: on a phone card the state is its tag; Pin / Unpin / Dismiss are in the card's "⋯".
    { key: 'state', label: 'State', width: '34%', render: (r) => <StateCell row={r} lane={lane} onState={onState} />, phoneRender: (r) => <StateTag row={r} /> },
    // CVL-461 S52: only while seo_competitor_audit is on (the read then carries competitorAudits).
    ...(audit && data?.competitorAudits ? [{ key: 'audit', label: 'Site audit', width: '18%', render: (r) => <AuditCell ws={audit.ws} row={r} audits={data.competitorAudits} room={audit.room} onOpen={audit.onOpen} /> }] : []),
  ];
  const table = (list, caption) => (
    // CVL-482 3.6: no pager — the whole list is read at once (up to 200), so the one that sat here was never pressable.
    <RoomTable sort={NO_SORT} caption={caption} columns={columns} rows={list} rowKey="domain"
      rowMenu={(r) => stateActions(r, lane, onState)} />
  );
  return (
    <>
      {onLane ? (
        <Box sx={{ px: 2, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
          {/* CVL-482 3.6: each lane is a tap target (44 px on a phone, 36 on a computer). */}
          <RadioGroup row value={lane} onChange={(e) => onLane(e.target.value)} aria-label="Lane" sx={{ '& .MuiFormControlLabel-root': TAP_SX }}>
            <FormControlLabel value="business" control={<Radio size="small" />} label="Businesses" />
            <FormControlLabel value="authority" control={<Radio size="small" />} label={`Authorities ${fmtNum(counts.authority ?? 0)}`} />
            <FormControlLabel value="directory" control={<Radio size="small" />} label={`Directories ${fmtNum(counts.directory ?? 0)}`} />
          </RadioGroup>
        </Box>
      ) : null}
      {data?.nothingFound && lane === 'business' ? <Box sx={{ p: 2 }}><StateCard kind="nothing" title={data.nothingFound} /></Box> : null}
      {rows.length === 0 && !(data?.nothingFound && lane === 'business') ? (
        <Box sx={{ p: 2 }}>
          {lane === 'business' && room ? (
            <ZeroReason {...room} screen="competitors"><StateCard kind="waiting" title="Competitors appear after your tracked searches are checked" text="They come from the search results rank tracking already reads." /></ZeroReason>
          ) : <StateCard kind="waiting" title={lane === 'local' ? 'No map-pack businesses seen yet' : 'Competitors appear after your tracked searches are checked'} text="They come from the search results rank tracking already reads." />}
        </Box>
      ) : null}
      {/* CVL-482 1.11: on a phone the State column's tag and its Pin / Unpin / Dismiss stay on the card (tag + "⋯"). */}
      {rows.length && !open ? table(rows, `${LANE_WORDS[lane] ?? 'Business'} competitors`) : null}
      {rows.length && open ? <TrackedList groups={groupRows(rows)} lane={lane} open={open} onOpen={onOpen} table={table} /> : null}
      {onShowHidden && (data?.hiddenUnrelated ?? 0) > 0 ? (
        <Box sx={{ px: 2, py: 1 }}>
          <Button size="small" onClick={() => onShowHidden(!showHidden)}>
            {showHidden ? 'Hide' : 'Show'} {fmtNum(data.hiddenUnrelated)} not competing with you (estimate)
          </Button>
        </Box>
      ) : null}
    </>
  );
}
DomainsTab.propTypes = { room: PropTypes.object, data: PropTypes.object, loading: PropTypes.bool, lane: PropTypes.string, onLane: PropTypes.func, onState: PropTypes.func.isRequired, showHidden: PropTypes.bool, onShowHidden: PropTypes.func, audit: PropTypes.object, open: PropTypes.object, onOpen: PropTypes.func };

/** CVL-482 3.3: one section of the tracked list — its heading line, then its table. */
function Section({ title, children }) {
  return (
    <Box component="section" aria-label={title} data-tracked-section="" sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
      <Typography variant="subtitle2" component="h3" sx={{ px: 2, pt: 1.5, pb: 0.5, overflowWrap: 'anywhere' }}>{title}</Typography>
      {children}
    </Box>
  );
}
Section.propTypes = { title: PropTypes.string.isRequired, children: PropTypes.node };

/** CVL-482 3.3 (owner Q3, Q4): tracked, suggestions, the rest behind Show all, dismissed under Hidden (N). The open
 *  state of Show all and Hidden lives in the URL (all=1, dismissed=1). */
function TrackedList({ groups, lane, open, onOpen, table }) {
  const { tracked, suggested, rest, hidden } = groups;
  const toggle = (label, k, on) => (
    <Button size="small" onClick={() => onOpen(k, !on)} aria-expanded={on} sx={TAP_SX}>{label}</Button>
  );
  return (
    <>
      <Section title={`${A.trackedHere} (${fmtNum(tracked.length)})`}>
        {tracked.length ? table(tracked, A.trackedHere)
          : lane === 'business' ? <Box sx={{ px: 2, pb: 2 }}><StateCard kind="nothing" title={A.noneTracked} /></Box> : null}
      </Section>
      {suggested.length ? <Section title={`${A.suggestions} · ${E.tableLine}`}>{table(suggested, A.suggestions)}</Section> : null}
      {open.all && rest.length ? <Section title={`${fmtNum(rest.length)} more`}>{table(rest, 'More competitors')}</Section> : null}
      {rest.length || hidden.length ? (
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1, px: 2, py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
          {rest.length ? toggle(open.all ? A.showFewer : A.showAll.replace('{n}', fmtNum(rest.length)), 'all', open.all) : null}
          {hidden.length ? toggle(`${A.hiddenCount.replace('{n}', fmtNum(hidden.length))} ${open.dismissed ? '▴' : '▾'}`, 'dismissed', open.dismissed) : null}
        </Stack>
      ) : null}
      {open.dismissed && hidden.length ? <Section title={A.hiddenCount.replace('{n}', fmtNum(hidden.length))}>{table(hidden, 'Hidden competitors')}</Section> : null}
    </>
  );
}
TrackedList.propTypes = { groups: PropTypes.object.isRequired, lane: PropTypes.string, open: PropTypes.object.isRequired, onOpen: PropTypes.func.isRequired, table: PropTypes.func.isRequired };

function PagesTab({ ws, market, tick, cursor, setParams }) {
  const r = useRoomRead('competitor-pages', ws, { market, cursor }, tick);
  if (r.loading && !r.data) return <TableSkeleton />;
  const rows = r.data?.rows ?? [];
  if (rows.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="No competitor pages rank on your money keywords in the last 30 days" /></Box>;
  const offset = offsetOf(cursor);
  return (
    <RoomTable sort={NO_SORT}
      caption="Competing pages"
      rows={rows}
      rowKey="url"
      columns={[
        { key: 'url', label: 'Competitor URL', width: '46%', title: (x) => x.url, render: (x) => <a href={x.url} target="_blank" rel="noreferrer noopener">{pathOf(x.url)} ↗</a> },
        { key: 'domain', label: 'Domain', width: '24%', phone: true },
        { key: 'moneyKeywords', label: 'Money keywords', align: 'right', width: '15%', phone: true, tip: 'Your money keywords this page ranks for.' },
        { key: 'bestPosition', label: 'Best position', align: 'right', width: '15%', phone: true },
      ]}
      footer={{ offset, shown: rows.length, hasPrev: Boolean(cursor), hasNext: Boolean(r.data?.next), onPrev: () => setParams({ cursor: cursorAt(cursor, -1) }), onNext: () => setParams({ cursor: r.data.next }) }}
    />
  );
}
PagesTab.propTypes = { ws: PropTypes.string.isRequired, market: PropTypes.any, tick: PropTypes.number, cursor: PropTypes.string, setParams: PropTypes.func };

function CompareTab({ ws, market, tick }) {
  const r = useRoomRead('competitor-compare', ws, { market }, tick);
  if (r.loading && !r.data) return <TableSkeleton />;
  const cols = r.data?.columns ?? [];
  if (cols.length <= 1) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="No competitor is used yet" text="Pin one, or wait for the next scoring run to pick them." /></Box>;
  const rows = (r.data?.metrics ?? []).map((m) => ({ metric: m, ...Object.fromEntries(cols.map((c) => [c.domain, c[m]])) }));
  return (
    <>
    {/* CVL-482 1.5: a site the owner added that no check has seen yet. */}
    {cols.some((c) => c.notSeen) ? <Typography variant="caption" data-testid="compare-not-seen" sx={{ display: 'block', px: 2, pt: 1, color: 'text.secondary' }}>{cols.filter((c) => c.notSeen).map((c) => c.domain).join(', ')}: {W.addedNotSeen}</Typography> : null}
    {r.data?.rivalsPending ? <Typography variant="caption" sx={{ display: 'block', px: 2, pt: 1, color: 'text.secondary' }}>Rival positions were not stored by these checks; they arrive with the next one. Until then their figures say “{E.notReadYet}”, never 0.</Typography> : null}
    <RoomTable sort={NO_SORT}
      caption="You versus your competitors"
      rows={rows}
      rowKey="metric"
      columns={[
        { key: 'metric', label: 'Metric', width: '28%', render: (x) => METRIC_WORDS[x.metric] ?? x.metric },
        ...cols.map((c) => ({ key: c.domain, label: c.domain === 'you' ? 'You' : c.domain, align: 'right', phone: true, render: (x) => (x[c.domain] == null ? <EmptyWord>{E.notReadYet}</EmptyWord> : fmtNum(x[c.domain])) })),
      ]}
    />
    </>
  );
}
CompareTab.propTypes = { ws: PropTypes.string.isRequired, market: PropTypes.any, tick: PropTypes.number };

function ClientsTab({ data }) {
  const sites = data?.sites ?? [];
  const rows = data?.competitors ?? [];
  if (rows.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title="No competitor qualifies on any of your sites yet" /></Box>;
  return (
    <>
    <RoomTable sort={NO_SORT}
      caption="Competitors across your sites"
      rows={rows}
      rowKey="domain"
      columns={[
        { key: 'domain', label: 'Competitor', width: '28%' },
        ...sites.map((s) => ({ key: s, label: s, align: 'right', phone: true, render: (x) => (x.bySite[s] === undefined ? <EmptyWord>{E.notARival}</EmptyWord> : x.bySite[s] == null ? <EmptyWord>{E.noVolumeYet}</EmptyWord> : fmtNum(x.bySite[s])) })),
      ]}
    />
    {/* Only competitors that qualify are listed here (seo-room-dashboard.mjs readAgencyRows), so every row meets this line. */}
    <Typography variant="caption" sx={{ display: 'block', px: 2, py: 1, color: 'text.secondary' }}>{E.tableLine}</Typography>
    </>
  );
}
ClientsTab.propTypes = { data: PropTypes.object };

function AddDialog({ open, allowance = null, onClose, onAdd }) {
  const [domain, setDomain] = React.useState('');
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="add-competitor">
      <DialogTitle id="add-competitor">Add a competitor</DialogTitle>
      <DialogContent>
        <TextField autoFocus fullWidth size="small" label="Domain" placeholder="rival.com" value={domain} onChange={(e) => setDomain(e.target.value)} sx={{ mt: 1 }} />
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>It is pinned: always used in your opportunities and rank tracking.</Typography>
        {/* CVL-482 3.6: what it uses, before the press, from the account's own allowance (none said when not gated). */}
        {allowance && Number.isFinite(allowance.limit)
          ? <Typography variant="caption" component="p" data-add-uses="" sx={{ color: 'text.secondary', m: 0 }}>{W.competitorAddUses.replace('{limit}', fmtNum(allowance.limit)).replace('{used}', fmtNum(allowance.used ?? 0))}</Typography>
          : null}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        {/* CVL-482 3.6 (owner Q8): Instant — the row shows at once, pinned, with Undo; a refusal is the room's banner. */}
        <ActionButton kind="instant" variant="contained" disabled={!domain.trim()} label="Add" run={() => { const d = domain.trim().toLowerCase(); setDomain(''); onAdd(d); }} />
      </DialogActions>
    </Dialog>
  );
}
AddDialog.propTypes = { open: PropTypes.bool, allowance: PropTypes.object, onClose: PropTypes.func, onAdd: PropTypes.func };
