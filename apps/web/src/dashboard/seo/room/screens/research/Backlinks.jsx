import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, StatStrip, StateCard } from '../../kit';
import { VIEW_TIPS } from '../../tips';
import { fmtDate, fmtNum, pathOf } from '../../format';
import { useRoomRead } from '../../api';
import { LOW_SPAM_MAX } from '../../../link-gap-view';
import { gapHidden, gapRows } from '../../../../../../seo-link-gap-shown.mjs';
import { LocalTable, PressButton, ResearchWaiting, SpendNote, press, refuse, useWaiting } from './shared';
import { SEO_RESEARCH as RW, SEO_ROOM as W } from '../../../../../../../../packages/db/src/owner-words';
import { hideSpam, listHeader, mismatchLine, rivalMismatch, rivalsEmptyLine } from './backlinks-view';

export const BACKLINK_TABS = [
  { value: 'referring', label: 'Referring domains' },
  { value: 'backlinks', label: W.researchBacklinks },
  { value: 'top-pages', label: 'Top pages' },
  { value: 'link-gap', label: 'Link gap' },
];
const LIST_FOR_TAB = { referring: 'domains', backlinks: 'backlinks', 'top-pages': 'pages' };

/**
 * Link gap on the competitor rules (PRD story 59): only sites linking to the
 * competitors the room USES, and never a site the spam score marks above the
 * data source's low band. A site with NEITHER a spam score NOR a rank is
 * hidden too (walkthrough 2026-10-08: those were link-shortener spam), and the
 * tab says how many were hidden and why.
 */
// CVL-621 #3: the rule is shared with the MCP read (seo-link-gap-shown.mjs); exported here as before.
export { gapRows, gapHidden };

/** Backlinks (PRD §11): strip, three bought lists, and the link gap. Every refresh is a press. */
export default function Backlinks({ ws, tab, tick, refresh, setParams, go, toast }) {
  const blob = useRoomRead('backlinks', ws, {}, tick);
  const lists = useRoomRead('backlink-lists', ws, {}, tick);
  const rivals = useRoomRead('competitors', ws, { room: 1, lane: 'business' }, tick);
  const active = tab ?? 'referring';
  const snaps = blob.data?.snapshots ?? [];
  const snap = snaps.at(-1) ?? null;
  const history = lists.data?.lists?.history?.rows ?? [];
  const month = history.at(-1) ?? null;
  const used = (rivals.data?.rows ?? []).filter((r) => r.used).map((r) => r.domain);
  const [hideSpamOn, setHideSpamOn] = React.useState(true);
  const gapPull = blob.data?.linkGapPull ?? null;
  const mismatch = rivalMismatch(gapPull, used);

  const [waiting, wrap] = useWaiting();
  // CVL-482 3.6: a Long press with its card in place; a press that did not happen (unreadable, already running,
  // refreshed today, the cap) is the banner's real reason, never "Backlinks checked." (inventory #5).
  const run = (action, body, done, title, what) => wrap(title, async () => {
    const r = await press(action, ws, body);
    if (!r.ok) return refuse(what, r);
    toast(done);
    refresh();
    return true;
  });

  const COLS = {
    domains: [
      { key: 'domain', label: 'Domain', width: '40%', render: (r) => r.domain },
      { key: 'backlinks', label: W.researchBacklinks, align: 'right', phone: true, render: (r) => fmtNum(r.backlinks) },
      { key: 'rank', label: 'Rank', align: 'right', phone: true, tip: 'The source’s authority score for the linking site.', render: (r) => fmtNum(r.rank) },
      { key: 'spam', label: 'Spam', align: 'right', tip: `Spam score; above ${LOW_SPAM_MAX} is outside the source’s low band.`, render: (r) => (r.spam == null ? '—' : <Pill tone={r.spam > LOW_SPAM_MAX ? 'warning' : 'neutral'}>{r.spam}</Pill>) },
      { key: 'firstSeen', label: 'First seen', render: (r) => fmtDate(r.firstSeen) },
    ],
    backlinks: [
      { key: 'from', label: 'From', width: '38%', render: (r) => r.from ?? '—', title: (r) => r.from ?? '' },
      { key: 'to', label: 'To', render: (r) => pathOf(r.to), title: (r) => r.to ?? '' },
      { key: 'anchor', label: 'Anchor', phone: true, render: (r) => r.anchor ?? '—' },
      { key: 'spam', label: 'Spam', align: 'right', phone: true, tip: `Spam score, the source’s estimate; above ${LOW_SPAM_MAX} is outside its low band.`, render: (r) => (r.spam == null ? '—' : <Pill tone={r.spam > LOW_SPAM_MAX ? 'warning' : 'neutral'}>{r.spam}</Pill>) },
      { key: 'follows', label: 'Follow', phone: true, render: (r) => (r.follows == null ? '—' : r.follows ? 'Yes' : 'No') },
      { key: 'firstSeen', label: 'First seen', render: (r) => fmtDate(r.firstSeen) },
    ],
    pages: [
      { key: 'page', label: 'Page', width: '50%', render: (r) => pathOf(r.page), title: (r) => r.page ?? '' },
      { key: 'backlinks', label: W.researchBacklinks, align: 'right', phone: true, render: (r) => fmtNum(r.backlinks) },
      { key: 'sites', label: 'Sites', align: 'right', phone: true, render: (r) => fmtNum(r.sites) },
    ],
  };
  const gapCols = [
    { key: 'referringDomain', label: 'Site', width: '35%', render: (r) => r.referringDomain },
    { key: 'linksTo', label: 'Links to', phone: true, render: (r) => r.linksTo.join(', ') },
    { key: 'rank', label: 'Rank', align: 'right', render: (r) => fmtNum(r.rank) },
    { key: 'spam', label: 'Spam', align: 'right', render: (r) => (r.spam == null ? 'no spam score' : r.spam) },
  ];

  const list = lists.data?.lists?.[LIST_FOR_TAB[active]] ?? null;
  // CVL-482 3.6: Referring domains is filtered too (its stored rows were spam-scored junk with no way to hide them).
  const spamFiltered = (active === 'backlinks' || active === 'referring') && list?.rows ? hideSpam(list.rows, hideSpamOn) : null;
  const shownRows = spamFiltered ? spamFiltered.rows : list?.rows ?? [];
  const gaps = gapRows(blob.data?.linkGaps, used);
  const hidden = gapHidden(blob.data?.linkGaps, used);
  const hiddenLine = [hidden.unvouched ? `${fmtNum(hidden.unvouched)} with no spam score and no rank` : null, hidden.spam ? `${fmtNum(hidden.spam)} scored over ${LOW_SPAM_MAX} for spam` : null].filter(Boolean).join(' · ');
  return (
    <>
      <RoomHeader
        title={W.researchBacklinks}
        tip={VIEW_TIPS.backlinks}
        meta={snap ? `${snap.target} · checked ${fmtDate(snap.takenOn)}` : 'Who links to this site, and who links to your competitors but not to you.'}
        actions={<PressButton ws={ws} label="Check now" busyLabel="Checking…" refreshedOn={snap?.takenOn} run={run('refresh-backlinks', {}, 'Backlinks checked.', RW.waitBacklinks, 'check backlinks')} />}
      />
      <Box sx={{ mt: -1, mb: 2 }}><SpendNote ws={ws} /></Box>
      <ResearchWaiting waiting={waiting} />
      {blob.loading && !blob.data ? <RoomSkeleton /> : null}
      {blob.error ? <StateCard kind="failed" title={blob.error} action={<Button variant="contained" size="small" onClick={refresh}>Retry</Button>} /> : null}
      {blob.data ? (
        <StatStrip tiles={[
          { label: 'Referring domains', value: snap ? fmtNum(snap.referringDomains) : '—', caption: snap ? `data source’s count, checked ${fmtDate(snap.takenOn)}` : 'Not checked yet — press Check now' },
          { label: W.researchBacklinks, value: snap ? fmtNum(snap.backlinks) : '—', caption: snap ? `live links, same check, ${fmtDate(snap.takenOn)}` : 'Not checked yet' },
          { label: 'New', value: month ? fmtNum(month.newSites) : '—', caption: month ? `sites, ${fmtDate(month.month)}, from the history list` : 'Needs the history list below' },
          { label: 'Lost', value: month ? fmtNum(month.lostSites) : '—', caption: month ? `sites, ${fmtDate(month.month)}, from the history list` : 'Needs the history list below' },
        ]} />
      ) : null}
      {blob.data && !month ? (
        // CVL-482 3.6: the New / Lost tiles fill from the history list, which nothing used to buy (DEAD).
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', mb: 2 }}>
          <PressButton ws={ws} variant="outlined" label={RW.getHistory} busyLabel="Reading…" run={run('buy-backlink-list', { kind: 'history' }, 'List updated.', RW.waitHistory, 'get the history list')} />
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{RW.historyNote}</Typography>
        </Box>
      ) : null}
      <ContentCard
        tabs={BACKLINK_TABS} tab={active} onTab={(t) => setParams({ tab: t })} label={W.researchBacklinks}
        right={active === 'link-gap'
          ? <PressButton ws={ws} label="Refresh link gap" refreshedOn={mismatch ? null : gapPull?.takenOn} run={run('refresh-link-gap', {}, 'Link gap refreshed.', RW.waitGap, 'refresh the link gap')} />
          : <PressButton ws={ws} label={list ? 'Refresh this list' : 'Get this list'} refreshedOn={list?.takenOn} run={run('buy-backlink-list', { kind: LIST_FOR_TAB[active] }, 'List updated.', RW.waitList, list ? 'refresh this list' : 'get this list')} />}
      >
        {active !== 'link-gap' ? (
          list?.rows?.length ? (
            <>
              <Typography variant="caption" sx={{ display: 'block', px: 2, pt: 1.5, color: 'text.secondary' }}>{listHeader(LIST_FOR_TAB[active], list)}</Typography>
              {spamFiltered ? (
                <Box sx={{ px: 2, display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                  <FormControlLabel label={`Hide spam above ${LOW_SPAM_MAX}`} control={<Switch size="small" checked={hideSpamOn} onChange={(e) => setHideSpamOn(e.target.checked)} />} />
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    {hideSpamOn ? `${fmtNum(spamFiltered.hidden)} hidden as likely spam (spam score is the source’s estimate)` : 'Showing every stored link, including ones the source scores as likely spam (its estimate).'}
                  </Typography>
                </Box>
              ) : null}
              <LocalTable caption={BACKLINK_TABS.find((t) => t.value === active).label} columns={COLS[LIST_FOR_TAB[active]]} rows={shownRows} rowKey={(r) => r.domain ?? r.from ?? r.page} />
            </>
          ) : <StateCard kind="waiting" title="This list has not been fetched yet" text={!month && !history.length ? 'Press “Get this list”. It reads the most important links the source holds for this site.' : 'Press “Get this list” to read it.'} />
        ) : null}
        {active === 'link-gap' && mismatch ? (
          <Box sx={{ px: 2, pt: 1.5, display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
            {/* CVL-482 3.6: one Refresh link gap (the header's), not a second one here. */}
            <Typography variant="body2">{mismatchLine(mismatch)} {RW.gapRefreshHint}</Typography>
          </Box>
        ) : null}
        {active === 'link-gap' ? (
          used.length === 0 ? (
            <StateCard kind="nothing" title="No competitors in use yet" text="The link gap compares you with the competitors the room uses. They appear after the first scoring run." action={<Button size="small" onClick={() => go('competitors')}>Open Competitors</Button>} />
          ) : gaps.length === 0 ? (
            <StateCard kind="nothing" title={gapPull ? 'No link-gap site passed the rules' : 'The link gap has not been checked yet'} text={!gapPull ? 'Press “Refresh link gap”.' : mismatch ? 'Refresh to compare the rivals you use now.' : (blob.data?.linkGaps ?? []).length ? rivalsEmptyLine(used.length) : `The data source returned no sites that link to ${used.join(', ')} but not to you, on ${fmtDate(gapPull.takenOn)}. That is its answer on that day, not proof.`} />
          ) : <LocalTable caption="Link gap" columns={gapCols} rows={gaps} rowKey="referringDomain" />
        ) : null}
        {active === 'link-gap' && hiddenLine ? (
          <Typography variant="caption" sx={{ display: 'block', px: 2, py: 1, color: 'text.secondary' }}>Hidden from this list: {hiddenLine}.</Typography>
        ) : null}
      </ContentCard>
    </>
  );
}
Backlinks.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, tick: PropTypes.number,
  refresh: PropTypes.func, setParams: PropTypes.func, go: PropTypes.func, toast: PropTypes.func,
};
