import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { LineChart } from '@mui/x-charts/LineChart';
import { RoomHeader, RoomSkeleton, StateCard } from '../kit';
import { refreshAfter, roomAction, roomEdit, sayRefusal, useRoomRead } from '../api';
import { fmtDate, fmtNum, pathOf } from '../format';
import { fmtCheckTime } from '../markets';
import { TRACK_WORDS as TW } from '../trackWords';
import { ActionButton, TAP_SX, startRefusal } from '../action';
import { useBriefAdds } from '../briefAdds';
import { SEO_ACTION as A } from '../../../../../../../packages/db/src/owner-words';

/** Position-over-time series: you + up to 3 rivals, on the same check dates. */
export function positionSeries(d) {
  const dates = [...new Set([...(d?.positionSeries90d ?? []).map((p) => p.date), ...(d?.rivalSeries90d ?? []).map((p) => p.date)])].sort();
  const you = Object.fromEntries((d?.positionSeries90d ?? []).map((p) => [p.date, p.position]));
  const rivals = [...new Set((d?.rivalSeries90d ?? []).map((r) => r.domain))].slice(0, 3);
  const series = [{ label: 'You', data: dates.map((x) => you[x] ?? null) }];
  for (const domain of rivals) {
    const by = Object.fromEntries((d.rivalSeries90d ?? []).filter((r) => r.domain === domain).map((r) => [r.date, r.position]));
    series.push({ label: domain, data: dates.map((x) => by[x] ?? null) });
  }
  return { dates, series };
}

/** Section 1, one line: where you rank, or exactly when that will be known. */
export function whereYouRank(d) {
  const t = d?.tiles ?? {};
  if (!d?.tracked) return 'Not tracked yet. Track it to see where you rank.';
  if (t.pending) return t.checking || t.checkingSince ? 'Checking now.' : t.nextCheckAt ? `First check ${fmtCheckTime(t.nextCheckAt)}.` : 'Waiting for its first check.';
  if (t.position != null && t.position <= 100) return `You rank ${t.position}${d.mappedPage ? ` with ${pathOf(d.mappedPage)}` : ''}.`;
  return `Not in Google's top ${t.checkedTo ?? 10}.`;
}

const WHERE = { title: 'in their title', h1: 'in their main heading', meta: 'in their search result description', url: 'in their address' };
/** "4 of the 5 top pages say "free seo audit" in their title. Yours doesn't." */
export function planSummary(item) {
  if (!item) return null;
  const share = `${item.agree} of the ${item.of} top pages`;
  if (WHERE[item.kind]) return `${share} say "${item.item}" ${WHERE[item.kind]}. Yours doesn't.`;
  if (item.kind === 'topic') return `${share} cover "${item.item}". Yours doesn't.`;
  if (item.kind === 'schema') return `${share} have ${item.item} markup. Yours doesn't.`;
  return `${share} have "${item.item}". Yours doesn't.`;
}

/** One thing to do, from one stored checklist item. */
export function todoLine(item) {
  if (item.kind === 'title') return `Put "${item.item}" in the page title.`;
  if (item.kind === 'h1') return `Put "${item.item}" in the main heading.`;
  if (item.kind === 'meta') return `Put "${item.item}" in the search result description.`;
  if (item.kind === 'topic') return `Add a section on "${item.item}".`;
  if (item.kind === 'schema') return `Add ${item.item} markup.`;
  return `Add "${item.item}".`;
}

/** Section 5: how hard, honestly, with an easier search when we hold one. */
export function howHardLines(d) {
  const kd = d?.tiles?.difficulty;
  if (kd == null) return [];
  const first = kd > 60 ? `${TW.hardToWin}: ${kd} out of 100.` : `${kd} out of 100 (${kd < 30 ? TW.easy : TW.medium}).`;
  const second = d.easier
    ? `An easier search for the same page: "${d.easier.keyword}" (${d.easier.difficulty} out of 100${d.easier.volume ? `, about ${fmtNum(d.easier.volume)} searches a month` : ''}).`
    : d.relatedHard ? 'The related searches we hold are all hard too.' : null;
  return [first, second].filter(Boolean);
}

const Section = ({ title, children }) => (
  <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
    <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>{title}</Typography>
    {children}
  </Card>
);
Section.propTypes = { title: PropTypes.string, children: PropTypes.node };

/**
 * Owner 2026-10-19 ("keep it simple"): one search, five answers, from stored data only: where you rank (or when
 * that will be known), your page and its Search Console numbers, who ranks above you and why (the stored page
 * plan), 1–3 things to do with ONE main button, and how hard it is. Empty charts are hidden, never drawn blank.
 * Opening it never buys anything; Check now is the free single-search check.
 */
export default function KeywordDetail({ ws, params, tick, go, toast }) {
  // CVL-532: Add to Content briefs starts its brief too, and one that cannot start says why (briefAdds.jsx).
  const adds = useBriefAdds(ws, { market: params?.market, toast });
  const keyword = params.kw ?? '';
  const k = useRoomRead('keyword', ws, { keyword, market: params.market }, tick);
  const [mapping, setMapping] = React.useState(false);
  if (!keyword) return <StateCard kind="nothing" title="No keyword chosen." action={<Button color="inherit" onClick={() => go('keywords')}>Back to Keywords</Button>} />;
  const d = k.data;
  if (!d && k.loading) return <RoomSkeleton />;
  const t = d?.tiles ?? {};
  const { dates, series } = positionSeries(d);
  // L8: Track and the mapped page change at once; Undo sends the reverse.
  const body = { keyword, market: params.market };
  const tracking = (on) => ({
    action: on ? 'track-keywords' : 'untrack-keywords',
    body: { keywords: [keyword], market: params.market },
    message: on ? A.searchTracked : A.trackingStopped,
    what: `${on ? 'track' : 'stop tracking'} “${keyword}”`,
    patch: { keyword: (x) => ({ ...x, tracked: on }) },
  });
  const track = () => roomEdit(ws, { ...tracking(!d?.tracked), back: tracking(Boolean(d?.tracked)) });
  const addToPlans = () => adds.run([keyword]);
  const mapTo = (pageUrl, message) => ({
    action: 'map-keyword-page', body: { ...body, pageUrl }, message, what: `map a page to “${keyword}”`,
    patch: { keyword: (x) => ({ ...x, mappedPage: pageUrl }) },
  });
  // CVL-482 3.6 (owner Q8): Long — "Starting…" on the press; started, the line above says "Checking now."; a check that
  // did not start (already checked today) is the room's banner with its reason, never a toast saying "Started.".
  const checkNow = async () => {
    const c = d.checkNow;
    const r = await roomAction('run-rank-now', ws, { location_code: c.location_code, language_code: c.language_code, device: c.device, keyword });
    refreshAfter('track-keywords', ws);
    const refused = startRefusal(r);
    if (refused) return sayRefusal(`check “${keyword}” now`, refused);
    if (r.body?.note) toast?.(r.body.note);
    return true;
  };
  const todo = d?.plan?.todo ?? [];
  const noReading = d?.tracked && t.pending && !(t.checking || t.checkingSince);
  // ONE main button: Track (not tracked), Check now (tracked, no reading yet), else Write the change (a stored plan).
  const main = !d?.tracked ? <ActionButton kind="instant" variant="contained" size="medium" label={TW.track} run={track} />
    : noReading && d.checkNow ? <ActionButton kind="long" variant="contained" size="medium" label="Check now" run={checkNow} />
      // The plan → draft path; with no stored plan yet, it opens there and is made first.
      : <Button variant="contained" onClick={() => go('opportunities', { brief: keyword })}>{TW.writeTheChange}</Button>;
  const above = d?.plan?.above?.length ? d.plan.above : (d?.top10 ?? []).slice(0, 5);
  const hard = howHardLines(d);
  return (
    <>
      <RoomHeader
        back={{ label: 'Keywords', onClick: () => go('keywords') }}
        title={keyword}
        meta={t.volume ? `about ${fmtNum(t.volume)} searches a month (estimate)` : null}
        actions={<>
          {d?.tracked ? <ActionButton kind="instant" label="Stop tracking" run={track} /> : null}
          <ActionButton kind="instant" variant="text" label={adds.label ?? TW.addToPlans} disabled={adds.busy} run={addToPlans} />
        </>}
      />
      <Section title={TW.whereYouRank}>
        <Typography variant="body1">{whereYouRank(d)}</Typography>
        {dates.length >= 2 ? (
          <Box role="img" aria-label={`Position of ${keyword} from ${fmtDate(dates[0])} to ${fmtDate(dates.at(-1))}`} sx={{ mt: 1 }}>
            <LineChart height={200} xAxis={[{ scaleType: 'point', data: dates.map(fmtDate) }]} yAxis={[{ reverse: true, min: 1 }]}
              series={series.map((s) => ({ ...s, showMark: false, connectNulls: false }))} />
          </Box>
        ) : null}
      </Section>
      <Section title={TW.yourPage}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2">{d?.mappedPage ? <Link href={d.mappedPage} target="_blank" rel="noreferrer">{pathOf(d.mappedPage)} ↗</Link> : 'No page targets this search yet.'}</Typography>
          {mapping ? (
            <TextField size="small" autoFocus placeholder="https://…" defaultValue={d?.mappedPage ?? ''} onKeyDown={async (e) => {
              if (e.key === 'Escape') setMapping(false);
              if (e.key !== 'Enter') return;
              // CVL-482 3.6: an empty Enter puts the crawl's own page back (null), never a stored '' address.
              const pageUrl = String(e.target.value ?? '').trim() || null;
              setMapping(false);
              roomEdit(ws, { ...mapTo(pageUrl, 'Page mapped'), back: mapTo(d?.mappedPage ?? null, 'Mapped page put back') });
            }} />
          ) : <Link component="button" type="button" onClick={() => setMapping(true)} sx={{ ...TAP_SX, display: 'inline-flex', alignItems: 'center' }}>change</Link>}
        </Stack>
        {d?.mappedPage ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            {d.pageGsc ? `Search Console, last 28 days: ${fmtNum(d.pageGsc.impressions)} ${d.pageGsc.impressions === 1 ? 'impression' : 'impressions'}, ${fmtNum(d.pageGsc.clicks)} ${d.pageGsc.clicks === 1 ? 'click' : 'clicks'}.` : 'Search Console has no data for this page.'}
          </Typography>
        ) : null}
      </Section>
      {above.length ? (
        <Section title={TW.whoRanksAbove}>
          {todo[0] ? <Typography variant="body2" sx={{ mb: 1 }}>{planSummary(todo[0])}</Typography> : null}
          <Stack component="ol" spacing={0.5} sx={{ m: 0, pl: 2.5 }}>
            {above.map((a) => (
              <Typography component="li" variant="body2" key={a.url ?? a.domain}>
                {a.url ? <Link href={a.url} target="_blank" rel="noreferrer">{a.domain}</Link> : a.domain}{a.title ? <Typography component="span" variant="caption" sx={{ color: 'text.secondary' }}> · {a.title}</Typography> : null}
              </Typography>
            ))}
          </Stack>
        </Section>
      ) : null}
      <Section title={TW.whatToDo}>
        {todo.length ? (
          <Stack component="ol" spacing={0.5} sx={{ m: 0, pl: 2.5, mb: 1.5 }}>{todo.map((i) => <Typography component="li" variant="body2" key={`${i.kind}:${i.item}`}>{todoLine(i)}</Typography>)}</Stack>
        ) : <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>{d?.plan ? 'Your page already has what most top pages share.' : 'Its content brief shows what the top pages share.'}</Typography>}
        {main}
      </Section>
      {hard.length ? (
        <Section title={TW.howHard}>
          {hard.map((line) => <Typography key={line} variant="body2">{line}</Typography>)}
        </Section>
      ) : null}
    </>
  );
}

KeywordDetail.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object, tick: PropTypes.number,
  go: PropTypes.func.isRequired, toast: PropTypes.func,
};
