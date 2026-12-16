import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AnswerBanner from '../../../blocks/AnswerBanner';
import { Pill, RoomSkeleton, StateCard } from '../kit';
import { ZeroReason } from '../FirstRunStrip';
import { fmtDate, fmtNum, pathOf } from '../format';
import { roomAction, roomEdit, useRoomRead } from '../api';
import { ActionButton, RowMenu, TAP_SX } from '../action';
import BriefStageBar from './BriefStageBar';
import { UNMEASURED, laterDates } from '../../../../../seo-brief-stages.mjs';
import { GSC_WAITING, GSC_WORDS, gscState } from '../gsc-state';
import { RESULTS, SEO_BRIEFS as BW, SEO_EMPTY, SEO_PUBLISHED as P, seoBriefsAnswer } from '../../../../../../../packages/db/src/owner-words';

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);
const day = (d) => d.toISOString().slice(0, 10);

/** CVL-482 2.1: the footer's Worked chip, saying what it covers — Worked of those judged (the newest ones when more
 *  could be judged than the read takes), and how many are too early (all); null without Search Console or with
 *  nothing to say. `a` is seo-brief-live.mjs briefsAfter. */
export function afterWorkedChip(a) {
  if (!a?.searchConsole) return null;
  const early = a.tooEarly ? fill(P.footerTooEarly, { n: fmtNum(a.tooEarly) }) : null;
  if (!a.judged) return early ? P.footerNoneYet : null;
  const worked = fill(a.judgeable > a.judged ? P.footerWorkedNewest : P.footerWorked, { n: fmtNum(a.worked), k: fmtNum(a.judged) });
  return early ? `${worked} · ${early}` : worked;
}

/** CVL-482 3.4: the header line — "Your turn · N of 5 · M more ideas · free until you pick one" (the ideas open every
 *  search, where one is picked). */
export function BriefsHeaderLine({ data, onSeeAll }) {
  const ideas = data?.ideas ?? 0;
  return (
    <Box component="span" data-briefs-header="">
      {fill(BW.yourTurnOf, { n: fmtNum(data?.yourTurn ?? 0), max: 5 })}
      {ideas ? <> · <Link component="button" type="button" onClick={onSeeAll} sx={{ verticalAlign: 'baseline' }}>{ideas === 1 ? BW.moreIdea : fill(BW.moreIdeas, { n: fmtNum(ideas) })}</Link></> : null}
    </Box>
  );
}
BriefsHeaderLine.propTypes = { data: PropTypes.object, onSeeAll: PropTypes.func.isRequired };

/** Review d: why a live page is not measured, in words — and the way to Search Console when there is one to take.
 *  `gsc`: the room's Search Console state (gsc-state.js), read only when a row has no Search Console numbers. */
function NotMeasured({ it, gsc, ws }) {
  if (!UNMEASURED.includes(it.worked?.state)) return null;
  const say = (children) => <Typography variant="body2" data-not-measured={it.worked.state} sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{children}</Typography>;
  if (it.worked.state === 'no_before') return say(BW.noBeforeRow);
  if (gsc === 'waiting') return say(`${GSC_WAITING}.`);
  const href = `#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`;
  const words = gsc === 'no-property' || gsc === 'reconnect' ? GSC_WORDS[gsc].button : P.noSearchConsole;
  return say(<Link href={href} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}>{words}</Link>);
}
NotMeasured.propTypes = { it: PropTypes.object.isRequired, gsc: PropTypes.string, ws: PropTypes.string };

/**
 * CVL-763 follow-up (UX review a2#10): a brief's search fact. The stored 101 (a check that did not find it in the top
 * 100) is "not in top 100", never "position 101"; no search volume is "no search volume yet", never "about 0 searches".
 * Both words are the owner's (GLOSSARY SEO_EMPTY). Here, not in format.js: the SEO server loads format.js as plain ESM,
 * and owner-words is TypeScript. `it`: { position?, basis?, volume? } from the Briefs read.
 */
export function briefFact(it) {
  if (it?.position != null) return it.position > 100 ? SEO_EMPTY.notInTop100 : `position ${it.position}`;
  if (it?.basis === 'volume') return it.volume > 0 ? `about ${fmtNum(it.volume)} searches a month (estimate)` : SEO_EMPTY.noVolumeYet;
  return null;
}

/** One row: the page, its search, the stage bar, its button and the "⋯" menu (Later with named dates, Not for us). */
function BriefRow({ it, R, menu, onOpen, onMake, spend, done = false, gsc = null, ws = null }) {
  const rate = it.rate?.visits ? Math.round((it.rate.results / it.rate.visits) * 100) : null;
  const facts = [
    rate == null ? null : `${rate}% ${R.did}`,
    briefFact(it),
  ].filter(Boolean).join(' · ');
  const draft = it.draftId && ['writing', 'ready_to_publish'].includes(it.stage);
  // A Completed row is never a brief to make: it opens its brief when it has one.
  const label = done ? (it.briefId ? BW.open : null) : it.status === 'not-started' ? BW.makeBrief : it.status === 'failed' ? BW.tryAgain : it.building ? null : draft ? BW.openDraft : BW.open;
  return (
    <Card component="li" variant="outlined" data-brief-item={it.status} data-stage={it.stage ?? 'idea'} sx={{ p: 1.5, minWidth: 0 }}>
      {/* A phone puts the buttons under the words: words, then the buttons. */}
      <Box sx={{ display: 'grid', columnGap: 1.5, rowGap: 1, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' } }}>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 0.25, md: 2 }} sx={{ alignItems: { md: 'center' } }}>
            <Typography component="h3" sx={{ fontWeight: 600, flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              {it.page ? pathOf(it.page) : `${BW.newPage} for “${it.keyword}”`}
            </Typography>
            {facts ? <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: { md: 'nowrap' } }}>{facts}</Typography> : null}
          </Stack>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', overflowWrap: 'anywhere' }}>
            {BW.searchToWin}: “{it.keyword}”{it.also?.length ? ` and ${it.also.length} more` : ''}
          </Typography>
          {/* Owner decision 2026-10-25 and review f: a Completed row says which day (its page address is the heading above) —
              its 28-day result, or the day it closed. doneAt is YYYY-MM-DD. */}
          {done && it.doneAt ? <Typography variant="caption" data-completed-at="" sx={{ color: 'text.secondary', display: 'block' }}>{fill(it.closed ? BW.closedOn : BW.resultOn, { date: fmtDate(it.doneAt) })}</Typography> : null}
          {/* A page D32 closed with no published draft has no stage left to show ("Live" would say Google is measuring it). */}
          {it.stage && !it.closed ? <BriefStageBar item={it} /> : null}
          <NotMeasured it={it} gsc={gsc} ws={ws} />
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: { xs: 'flex-end', sm: 'flex-start' }, '&:empty': { display: 'none' } }}>
          {it.status === 'thin' ? <Pill tone="warning">{BW.thin}</Pill> : null}
          {/* CVL-482 1.12 (owner Q9): Make brief / Try again is one press (Long + Spend); an idea is free until then. */}
          {(label === BW.tryAgain || label === BW.makeBrief) && onMake ? <ActionButton kind="long" label={label} spend={spend} run={() => onMake(it.keyword)} sx={{ minHeight: 44 }} />
            : label ? <Button size="small" variant="outlined" sx={{ minHeight: 44 }} onClick={() => onOpen(it.keyword, draft ? 'draft' : 'brief')}>{label}</Button> : null}
          {menu ? <RowMenu label={it.keyword} items={menu} /> : null}
        </Stack>
      </Box>
    </Card>
  );
}
BriefRow.propTypes = { it: PropTypes.object.isRequired, R: PropTypes.object.isRequired, menu: PropTypes.array, onOpen: PropTypes.func.isRequired, onMake: PropTypes.func, spend: PropTypes.object, done: PropTypes.bool,
  gsc: PropTypes.string, ws: PropTypes.string };

const Heading = ({ children }) => <Typography component="h2" variant="overline" sx={{ color: 'text.secondary', lineHeight: 1.6, mt: 1 }}>{children}</Typography>;
Heading.propTypes = { children: PropTypes.node };

/** Older, Not for us and Later: what left the list, each row with its way back. */
function SideList({ kind, list, line, search = false, rowAction }) {
  const [find, setFind] = React.useState('');
  const rows = (list?.rows ?? []).filter((r) => !find || `${r.keyword} ${r.page ?? ''}`.toLowerCase().includes(find.toLowerCase()));
  return (
    <Box component="section" aria-label={kind} data-briefs-side={kind} sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>{line}</Typography>
      {search ? <TextField size="small" fullWidth label={BW.olderSearch} value={find} onChange={(e) => setFind(e.target.value)} sx={{ mb: 1 }} /> : null}
      <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {rows.map((r) => (
          <Stack component="li" key={r.keyword} direction="row" spacing={1} data-row="" sx={{ alignItems: 'center', minHeight: 44, minWidth: 0 }}>
            <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              {r.page ? pathOf(r.page) : `${BW.newPage} for “${r.keyword}”`}
              <Box component="span" sx={{ color: 'text.secondary' }}> · “{r.keyword}”{r.laterUntil ? ` · ${fill(BW.laterUntil, { date: fmtDate(r.laterUntil.slice(0, 10)) })}` : ''}</Box>
            </Typography>
            {rowAction(r)}
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}
SideList.propTypes = { kind: PropTypes.string.isRequired, list: PropTypes.object, line: PropTypes.string.isRequired, search: PropTypes.bool, rowAction: PropTypes.func.isRequired };

/**
 * CVL-388 S26 (grill Q26, design app-12) and CVL-482 3.4 (owner Q10, Q13): Content briefs — ONE list with stages.
 * YOUR TURN: at most 5 items waiting on the owner (To review, Ready to publish), then the ones being written; each row
 * has its stage bar and a "⋯" menu (Later with named dates, Not for us; Instant with Undo). WAITING ON GOOGLE: the
 * published pages being measured. LIVE · NOT MEASURED (review d): live pages Google's numbers cannot judge, each row
 * saying why (Search Console to connect, or none from before it went live). COMPLETED, the final section (owner decision 2026-10-25): pages whose 28-day result
 * is in, and pages D32 closed with no published draft, each with its date; every page is in exactly one place, and the
 * heading counts the read's own `done`. Footer: Older (unopened 30 days, searchable), Not for us
 * and Later, each with its way back; nothing is deleted. Every stored search is one press away (See all searches).
 */
export default function BriefsList({ ws, market, siteType, tick, onOpen, onSeeAll, header, onMake = null, spend = null, go = null }) {
  const { data, loading, error } = useRoomRead('briefs', ws, { market }, tick);
  const [side, setSide] = React.useState(null);
  // Review d: the room's Search Console state, read only when a live page has no Search Console numbers.
  const unmeasured = data?.unmeasured ?? [];
  const conn = useRoomRead(unmeasured.some((i) => i.worked?.state === 'no_search_console') ? 'connections' : null, ws, {}, tick);
  if (loading && !data) return <RoomSkeleton />;
  if (error) return <StateCard kind="failed" title="Content briefs did not load" text={error} />;
  const R = RESULTS[siteType] ?? RESULTS.unknown;
  const items = data?.items ?? [];
  const waiting = data?.waiting ?? [];
  const results = data?.results ?? [];
  const unchecked = data?.unchecked ?? [];
  const elsewhere = data?.elsewhere ?? [];
  const dates = laterDates(new Date());
  // Instant (owner Q8): the row leaves at once; Undo shows it again; a refusal puts it back and says why.
  const moved = (it, to) => (d) => ({
    ...d, items: (d.items ?? []).filter((x) => x.keyword !== it.keyword),
    yourTurn: Math.max(0, (d.yourTurn ?? 0) - (['to_review', 'ready_to_publish'].includes(it.stage) ? 1 : 0)),
    [to]: { count: (d[to]?.count ?? 0) + 1, rows: [{ keyword: it.keyword, page: it.page }, ...(d[to]?.rows ?? [])] },
  });
  const mark = (it, action, extra, message, to) => roomEdit(ws, {
    action: 'opportunity-act', body: { keyword: it.keyword, mark: action, market, ...extra }, message, what: `set aside “${it.keyword}”`,
    patch: { briefs: moved(it, to) },
    back: { action: 'opportunity-act', body: { keyword: it.keyword, mark: 'show-again', market }, message: BW.shownAgain, what: `show “${it.keyword}” again` },
  });
  const menuOf = (it) => [
    { label: fill(BW.laterTomorrow, { date: fmtDate(day(dates.day)) }), onClick: () => mark(it, 'later', { until: 'day' }, BW.setForLater, 'later') },
    { label: fill(BW.laterWeek, { date: fmtDate(day(dates.week)) }), onClick: () => mark(it, 'later', { until: 'week' }, BW.setForLater, 'later') },
    { label: fill(BW.laterMonth, { date: fmtDate(day(dates.month)) }), onClick: () => mark(it, 'later', { until: 'month' }, BW.setForLater, 'later') },
    { label: BW.notForUs, onClick: () => mark(it, 'not-for-us', {}, BW.markedNotForUs, 'notForUs') },
  ];
  const showAgain = (r, from) => roomEdit(ws, {
    action: 'opportunity-act', body: { keyword: r.keyword, mark: 'show-again', market }, message: BW.shownAgain, what: `show “${r.keyword}” again`,
    patch: { briefs: (d) => ({ ...d, [from]: { count: Math.max(0, (d[from]?.count ?? 0) - 1), rows: (d[from]?.rows ?? []).filter((x) => x.keyword !== r.keyword) } }) },
    back: { action: 'opportunity-act', body: { keyword: r.keyword, market, ...(from === 'later' ? { mark: 'later', until: (r.laterUntil ?? '').slice(0, 10) || 'day' } : { mark: 'not-for-us' }) },
      message: from === 'later' ? BW.setForLater : BW.markedNotForUs, what: `set aside “${r.keyword}”` },
  });
  const again = (r) => <ActionButton kind="instant" variant="text" label={BW.showAgain} run={() => showAgain(r, side === 'later' ? 'later' : 'notForUs')} />; // CVL-482 3.6: Instant
  // Opening an Older item brings it back to the list (open-brief, again).
  const openOlder = (r) => <Button size="small" sx={TAP_SX} onClick={() => { if (r.briefId) void roomAction('open-brief', ws, { briefId: r.briefId, again: true }); onOpen(r.keyword, r.draftId && ['writing', 'ready_to_publish'].includes(r.stage) ? 'draft' : 'brief'); }}>{BW.open}</Button>;
  const footer = [['older', BW.olderCount, data?.older], ['notForUs', BW.notForUsCount, data?.notForUs], ['later', BW.laterCount, data?.later]]
    .filter(([k, , l]) => k !== 'later' || l?.count);
  const gsc = gscState(conn.data?.connections, false, Boolean(conn.error));
  const row = (it, done = false) => <BriefRow key={`${it.page ?? 'new'}:${it.keyword}`} it={it} R={R} onOpen={onOpen} onMake={onMake} spend={spend} done={done} gsc={gsc} ws={ws}
    menu={['live', 'worked', 'got_worse', 'no_clear_change'].includes(it.stage) || it.building ? null : menuOf(it)} />;
  return (
    <>
      {header(data)}
      {data?.allowance ? (
        <Typography variant="body2" data-briefs-allowance="" sx={{ color: 'text.secondary', mt: -1.5, mb: 2 }}>
          {fill(BW.allowanceLine, { n: fmtNum(data.allowance.used), m: fmtNum(data.allowance.limit), auto: fmtNum(data.allowance.auto), yours: fmtNum(data.allowance.yours) })}
        </Typography>
      ) : null}
      <Stack spacing={1.5} data-seo="briefs">
        <AnswerBanner>{seoBriefsAnswer({ items, more: (data?.more ?? 0) + (data?.ideas ?? 0) })}</AnswerBanner>
        {go && !items.length && !waiting.length && !unmeasured.length && !results.length ? <ZeroReason ws={ws} tick={tick} screen="briefs" go={go} /> : null}
        <Box component="section" aria-label={BW.yourTurn}>
          <Heading>{BW.yourTurn}</Heading>
          <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {items.map((it) => row(it))}
            {elsewhere.map((x) => (
              <Card component="li" variant="outlined" key={`elsewhere:${x.keyword}`} data-brief-item="won-elsewhere" sx={{ p: 1.5, bgcolor: 'action.hover', minWidth: 0 }}>
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={{ fontWeight: 600 }}>{BW.wonElsewhereRow}:</Box> “{x.keyword}”{x.message ? ` — ${x.message}` : ''}
                </Typography>
              </Card>
            ))}
          </Stack>
        </Box>
        {waiting.length ? (
          <Box component="section" aria-label={BW.sectionWaiting}>
            <Heading>{BW.sectionWaiting}</Heading>
            <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>{waiting.map((it) => row(it))}</Stack>
          </Box>
        ) : null}
        {unmeasured.length ? (
          <Box component="section" aria-label={BW.sectionNotMeasured} data-briefs-unmeasured="">
            <Heading>{BW.sectionNotMeasured}</Heading>
            <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>{unmeasured.map((it) => row(it))}</Stack>
          </Box>
        ) : null}
        {unchecked.length ? (
          <Box component="section" aria-label={BW.sectionNotChecked} data-briefs-unchecked="">
            <Heading>{BW.sectionNotChecked}</Heading>
            <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>{unchecked.map((it) => row(it))}</Stack>
          </Box>
        ) : null}
        {results.length ? (
          <Box component="section" aria-label={BW.completed} data-briefs-completed="">
            <Heading>{`${BW.completed} (${fmtNum(data?.done ?? results.length)})`}</Heading>
            <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>{results.map((it) => row(it, true))}</Stack>
          </Box>
        ) : null}
        {/* CVL-482 2.1: published briefs the crawl confirmed live, and what Worked says for them. */}
        {data?.after?.published ? (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }} data-brief="after-chips">
            <Pill tone="success">{fill(P.footerConfirmed, { n: fmtNum(data.after.confirmed), m: fmtNum(data.after.published) })}</Pill>
            {afterWorkedChip(data.after) ? <Pill tone={data.after.worked ? 'success' : 'neutral'}>{afterWorkedChip(data.after)}</Pill> : null}
          </Stack>
        ) : null}
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {data?.rankedBy === 'views' ? BW.rankedByViews : BW.rankedBy}
          {data?.more ? ` ${fmtNum(data.more)} more ${data.more === 1 ? 'page waits' : 'pages wait'} for a place in Your turn.` : ''}
          {data?.wonElsewhere > elsewhere.length ? ` ${fmtNum(data.wonElsewhere - elsewhere.length)} more ${data.wonElsewhere - elsewhere.length === 1 ? 'search is' : 'searches are'} ${BW.wonElsewhere}.` : ''}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap data-briefs-footer="" sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          {footer.map(([k, words, l]) => (
            <Button key={k} size="small" variant={side === k ? 'contained' : 'outlined'} aria-pressed={side === k} sx={TAP_SX} onClick={() => setSide(side === k ? null : k)}>
              {fill(words, { n: fmtNum(l?.count ?? 0) })}
            </Button>
          ))}
          <Link component="button" type="button" onClick={onSeeAll} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>{BW.seeAll}</Link>
        </Stack>
        {side === 'older' ? <SideList kind={fill(BW.olderCount, { n: data?.older?.count ?? 0 })} list={data?.older} line={BW.olderLine} search rowAction={openOlder} /> : null}
        {side === 'notForUs' ? <SideList kind={fill(BW.notForUsCount, { n: data?.notForUs?.count ?? 0 })} list={data?.notForUs} line={BW.notForUsLine} rowAction={again} /> : null}
        {side === 'later' ? <SideList kind={fill(BW.laterCount, { n: data?.later?.count ?? 0 })} list={data?.later} line={BW.laterLine} rowAction={again} /> : null}
      </Stack>
    </>
  );
}
BriefsList.propTypes = {
  ws: PropTypes.string.isRequired, market: PropTypes.string, siteType: PropTypes.string, tick: PropTypes.number,
  onOpen: PropTypes.func.isRequired, onSeeAll: PropTypes.func.isRequired, header: PropTypes.func.isRequired,
  onMake: PropTypes.func, spend: PropTypes.object, go: PropTypes.func,
};
