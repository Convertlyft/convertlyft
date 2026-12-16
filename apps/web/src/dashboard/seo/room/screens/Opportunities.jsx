import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ContentCard, Dots, Pill, RoomHeader, RoomSkeleton, RoomTable, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { ACTION_WORDS, fmtDate, fmtNum, pathOf } from '../format';
import { exportHref, roomEdit, useRoomRead } from '../api';
import { markSeen } from '../store';
import BriefDrawer, { BriefBody } from './BriefDrawer';
import { offsetOf, cursorFor as cursorAt } from './paging';
import { SEO_ROOM as W, SEO_BRIEFS as BW, DAILY_LIMIT as DL, SEO_ACTION as A } from '../../../../../../../packages/db/src/owner-words';
import BriefsList, { BriefsHeaderLine } from './BriefsList';
import { ActionButton, spendLabel } from '../action';
import { makeBrief, useBriefSpend } from './makeBrief';

/** Cursor = base64url(offset), as the server writes it. */
export { offsetOf, cursorAt };

// kit RoomTable reads sort.key === column.sortKey; a sentinel keeps unsorted columns unmarked.
export const NO_SORT = { key: '__none__', dir: 'desc' };

// Rankings bug 3 (2026-10-19): no "Track" filter. It listed only suggestions to START tracking (a Search Console
// near-miss on an untracked money search) and was empty on every site; what is tracked lives on Rankings and Keywords.
const FILTERS = [[undefined, 'All', 'total'], ['improve', 'Improve page', 'improve'], ['create', 'Create page', 'create']];

/**
 * SEO room rebuild (PRD §7) — the to-do list: each suggestion mapped to a page
 * (or "new page") with one action, ranked by priority, with its reason.
 * URL state: `act` = action filter, `src=ready` = only rows whose brief is
 * ready (`brief` is taken by the open brief's keyword), `cursor` = page,
 * `brief` = the brief open in the drawer, `tab=brief` = that brief full page, `lock` = the page a refresh brief is
 * locked to (CVL-482 1.1).
 */
export default function Opportunities({ ws, params, tab, room, tick, refresh, go, setParams, toast }) {
  const market = params.market;
  const spend = useBriefSpend(); // CVL-482 1.12: what one brief uses, on the button
  React.useEffect(() => { markSeen(); }, []);
  const { data, loading, error } = useRoomRead('opportunities', ws, {
    market, action: params.act, brief: params.src === 'ready' ? 'ready' : undefined, cursor: params.cursor,
  }, tick);

  // CVL-482 1.1: `lock` = the page a "Refresh this page" brief is locked to (with or without a search in `brief`).
  // CVL-482 3.4: `tab=draft` = the brief's Draft tab (its draft, where Drafts used to be).
  if ((tab === 'brief' || tab === 'draft') && (params.brief || params.lock)) {
    return (
      <>
        <BriefBody ws={ws} keyword={params.brief ?? ''} page={params.lock} market={market} go={go} toast={toast}
          draftTab={{ open: tab === 'draft', onTab: (t) => setParams({ tab: t }) }}
          back={{ label: W.menuPlans, onClick: () => setParams({ tab: undefined, brief: undefined, lock: undefined }) }} />
      </>
    );
  }
  if (loading && !data) return <RoomSkeleton />;

  const counts = data?.counts ?? {};
  const rows = data?.rows ?? [];
  const offset = offsetOf(params.cursor);

  // L8: the row says Tracking at once; Undo stops tracking it.
  const acted = (keyword, to) => ({ opportunities: (d) => ({ ...d, rows: (d.rows ?? []).map((x) => (x.keyword === keyword ? { ...x, acted: to } : x)) }) });
  const track = (r) => roomEdit(ws, {
    // CVL-388 S26: track-keywords, not opportunity-act — that one's own `action: 'track'` field took the place of the
    // action's name in the posted body, so the press never reached it. track-keywords marks the row acted (it is a
    // track row) and starts the search's first check.
    action: 'track-keywords', body: { keywords: [r.keyword], market, source: 'suggested' }, message: A.searchTracked, // CVL-482 1.11: ≤3 words
    patch: acted(r.keyword, 'track'), what: `track “${r.keyword}”`,
    back: { action: 'untrack-keywords', body: { keywords: [r.keyword], market }, message: A.trackingStopped, what: `stop tracking “${r.keyword}”`, patch: acted(r.keyword, r.acted ?? null) },
  });
  const openBrief = (r) => setParams({ brief: r.keyword });
  // CVL-482 1.12 (owner Q9): Make brief / Try again is ONE press — the request, then the brief opens on its waiting card.
  const make = async (keyword) => {
    const r = await makeBrief(ws, { keyword, market }, spend);
    if (r) setParams({ brief: keyword });
    return Boolean(r);
  };

  const columns = [
    { key: 'keyword', label: 'Keyword', width: '22%', render: (r) => r.keyword, title: (r) => r.keyword },
    { key: 'page', label: 'Page', width: '20%', phone: true, title: (r) => r.pageUrl ?? 'A new page', render: (r) => (r.pageUrl ? pathOf(r.pageUrl) : '— new page —') },
    { key: 'action', label: 'Action', width: 90, phone: true, render: (r) => <Pill tone={r.action === 'track' ? 'info' : 'neutral'}>{ACTION_WORDS[r.action]}</Pill> },
    { key: 'priority', label: 'Priority', width: 90, tip: 'Search volume × how winnable it is × how close it is to a sale. Higher first.', render: (r) => <Dots n={r.dots} /> },
    { key: 'why', label: 'Why', width: '24%', phone: true, title: (r) => `${r.reason} · evidence ${fmtDate(r.evidenceDate)}`, render: (r) => r.reason },
    {
      key: 'brief', label: 'Brief', width: 150, render: (r) => {
        if (r.action === 'track') {
          return r.acted === 'track' ? <Pill tone="success">Tracking</Pill>
            : <ActionButton kind="instant" variant="text" label="Track" run={() => track(r)} />;
        }
        if (r.acted === 'done') return <Pill tone="success">Done</Pill>; // CVL-446 B4: its page shipped
        // S1b: only a complete brief opens as one; nothing empty is offered as a plan.
        if (r.briefState === 'preparing') return <Typography variant="body2" sx={{ color: 'text.secondary' }}>Being prepared…</Typography>;
        if (r.briefState === 'thin') return <Typography variant="body2" sx={{ color: 'text.secondary' }} title="We could not read enough of the pages that rank for this search to make a plan.">Not enough to go on</Typography>;
        // CVL-544: a brief with facts still to fill opens like a complete one, and says so.
        if (r.briefState === 'complete' || r.briefState === 'needs_facts') return <Button size="small" title={r.briefState === 'needs_facts' ? BW.needsFacts : undefined} onClick={(e) => { e.stopPropagation(); openBrief(r); }}>Open →</Button>;
        return <ActionButton kind="long" variant="text" label={r.briefState === 'retry' ? 'Try again' : BW.makeBrief} spend={spend} run={() => make(r.keyword)} />;
      },
      // CVL-482 3.5: on a phone card the brief's state in words; its one action is in the card's "⋯".
      phoneRender: (r) => (r.action === 'track' ? (r.acted === 'track' ? <Pill tone="success">Tracking</Pill> : BW.notStarted)
        : r.acted === 'done' ? <Pill tone="success">Done</Pill>
          : { preparing: BW.writing, thin: BW.thin, complete: BW.ready, needs_facts: BW.needsFacts, retry: BW.failed }[r.briefState] ?? BW.notStarted),
    },
  ];

  const nothing = !loading && rows.length === 0;
  const drawer = (
    <BriefDrawer
      open={Boolean(params.brief || params.lock)}
      onClose={() => { setParams({ brief: undefined, lock: undefined }); refresh(); }}
      ws={ws}
      keyword={params.brief ?? ''}
      page={params.lock}
      market={market}
      go={go}
      toast={toast}
      onFullPage={() => setParams({ tab: 'brief' })}
    />
  );
  // CVL-388 S26 (grill Q26): one item per page by default; every stored search one press away (all=1).
  if (params.all !== '1') {
    return (
      <>
        {/* CVL-482 3.4: "Your turn · N of 5 · M more ideas" beside the title; a brief opens as its own page (app-13). */}
        <BriefsList ws={ws} market={market} siteType={room?.siteType?.type} tick={tick} go={go}
          header={(list) => (
            <>
              <RoomHeader title={W.menuPlans} tip={VIEW_TIPS.opportunities}
                meta={<><BriefsHeaderLine data={list} onSeeAll={() => setParams({ all: '1', cursor: undefined })} /> · search data refreshed {fmtDate(data?.refreshedAt)}</>} />
              {data?.waitingForCap ? <StateCard kind="cap" title={DL.atLimitTitle} text={`${DL.used_up} The list updates on the next run. ${DL.storedStill}`} /> : null}
            </>
          )}
          onOpen={(keyword, to = 'brief') => setParams({ brief: keyword, tab: to })} spend={spend} onSeeAll={() => setParams({ all: '1', cursor: undefined })}
          onMake={async (keyword) => { const r = await makeBrief(ws, { keyword, market }, spend); if (r) setParams({ brief: keyword, tab: 'brief' }); return Boolean(r); }} />
        {drawer}
      </>
    );
  }
  return (
    <>
      <RoomHeader
        title={W.menuPlans}
        tip={VIEW_TIPS.opportunities}
        meta={`${fmtNum(counts.ready ?? 0)} ready${counts.preparing ? ` · ${fmtNum(counts.preparing)} being prepared` : ''} · ${fmtNum(counts.total ?? 0)} total · search data refreshed ${fmtDate(data?.refreshedAt)}`}
        actions={(
          <Stack direction="row" spacing={1}>
            <Button size="small" onClick={() => setParams({ all: undefined, act: undefined, src: undefined, cursor: undefined })}>{BW.hideAll}</Button>
            <Button component="a" href={exportHref('opportunities', ws, { market, action: params.act })} variant="outlined" size="small">Export</Button>
          </Stack>
        )}
      />
      {data?.waitingForCap ? <StateCard kind="cap" title={DL.atLimitTitle} text={`${DL.used_up} The list updates on the next run. ${DL.storedStill}`} /> : null}
      {error ? <StateCard kind="failed" title={`${W.menuPlans} did not load`} text={error} action={<Button variant="contained" onClick={refresh}>Retry</Button>} /> : null}
      <ContentCard
        label={`${W.menuPlans} list`}
        toolbar={(
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1, width: '100%' }}>
            {FILTERS.map(([v, label, key]) => (
              <Button key={label} size="small" variant={params.act === v ? 'contained' : 'outlined'} aria-pressed={params.act === v}
                onClick={() => setParams({ act: v, cursor: undefined })}>{label} {fmtNum(counts[key] ?? 0)}</Button>
            ))}
            <Stack sx={{ flexGrow: 1 }} />
            <Button size="small" variant={params.src === 'ready' ? 'contained' : 'outlined'} aria-pressed={params.src === 'ready'}
              onClick={() => setParams({ src: params.src === 'ready' ? undefined : 'ready', cursor: undefined })}>Brief: Ready</Button>
          </Stack>
        )}
      >
        {nothing ? (
          <StateCard kind={room?.flow?.opportunities === 'failed' ? 'failed' : 'nothing'}
            title={params.act || params.src ? 'Nothing matches this filter' : `${W.menuPlans} appear after keywords and competitors are ready`}
            text={params.act || params.src ? null : 'The chain finds them from what your competitors win, related searches and Search Console near-misses.'}
            action={params.act || params.src ? <Link component="button" onClick={() => setParams({ act: undefined, src: undefined })}>Clear filters</Link>
              : <Button onClick={() => go('dashboard')}>See progress</Button>} />
        ) : (
          <RoomTable
            caption={W.menuPlans}
            sort={NO_SORT}
            columns={columns}
            rows={rows}
            rowKey="keyword"
            loading={loading}
            onRowClick={(r) => (r.action === 'track' ? null : openBrief(r))}
            // CVL-482 1.11: on a phone the row's one action sits in the card's "⋯" menu.
            rowMenu={(r) => (r.action === 'track' ? (r.acted === 'track' ? [] : [{ label: 'Track', onClick: () => track(r) }])
              : r.briefState === 'complete' || r.briefState === 'needs_facts' ? [{ label: 'Open', onClick: () => openBrief(r) }]
                : ['preparing', 'thin'].includes(r.briefState) || r.acted === 'done' ? [] : [{ label: spendLabel(r.briefState === 'retry' ? 'Try again' : BW.makeBrief, spend), onClick: () => make(r.keyword), disabled: Boolean(spend && spend.left <= 0) }])}
            footer={{
              offset, shown: rows.length, total: params.act ? counts[params.act] : params.src ? null : counts.total,
              hasPrev: offset > 0, hasNext: Boolean(data?.next),
              onPrev: () => setParams({ cursor: cursorAt(Math.max(0, offset - 50)) }),
              onNext: () => setParams({ cursor: data.next }),
            }}
          />
        )}
      </ContentCard>
      {drawer}
    </>
  );
}

Opportunities.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object.isRequired, tab: PropTypes.string, room: PropTypes.object,
  tick: PropTypes.number, refresh: PropTypes.func.isRequired, go: PropTypes.func.isRequired, setParams: PropTypes.func.isRequired, toast: PropTypes.func.isRequired,
};
