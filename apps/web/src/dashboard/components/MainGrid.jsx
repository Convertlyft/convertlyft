import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import Typography from '@mui/material/Typography';
import PropTypes from 'prop-types';
import Copyright from '../internals/components/Copyright';
import { LOOK_C } from '../../shared-theme/lookC';
import { FirstDayCard, GetStartedCard, SetupFoot, TagLiveCard, useFirstData, useSetup } from './HomeGuide';
import InstallVerifyNote from './InstallVerifyNote';
import FirstAuditLine from './LazyFirstAuditLine'; // CVL-500 B: loaded on demand (bundle budget)
import HomeHeading from './home/HomeHeading';
import { useLiveJson } from '../internals/useLiveJson';
import MetricCard from './home/MetricCard';
import ZoneLine from './home/ZoneLine';
import { reportZone } from '../internals/reportZone';
import NeedsYou, { HomeAnswer, hasNeedsCard, useHomeTodos } from './home/NeedsYou';
import KeepOutBanner from './home/KeepOutBanner';
import ReviewHomeLine from './home/ReviewHomeLine';
import LiveChip from './home/LiveChip';
import { useSiteTypeRead } from '../internals/useSiteType';
import PagesAndPlaces from './home/PagesAndPlaces';
import VisitsLimitCard from './upgrade/VisitsLimitCard';
import TooSlowCard from './TooSlowCard';
import { freshness, homePeriod, homeState } from '../internals/homeMetrics';
import { readGetStarted, rememberGetStarted, setupProgress } from '../internals/home-guide';

/** localStorage can throw on access alone; the logic swallows an undefined. */
const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

/**
 * D4 / STORY 24 — THE COMPOSER ON THE FRONT DOOR.
 *
 * D4 names three things on Home: headline numbers, the top feed cards, and a
 * composer. IT DOES NOT ANSWER HERE. It hands the text to `onAsk`, which
 * navigates to Ask and sends on the shell's runtime. Ask is switched off
 * (askSwitch.js), so there is no `onAsk` and no composer until it comes back.
 */
function HomeComposer({ onAsk }) {
  const [text, setText] = React.useState('');
  const send = () => {
    const question = text.trim();
    if (!question) return;
    setText('');
    onAsk(question);
  };
  return (
    <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-end', maxWidth: 720 }}>
      <TextField
        fullWidth
        multiline
        maxRows={4}
        size="small"
        value={text}
        placeholder="Ask anything about this site"
        aria-label="Ask anything about this site"
        onChange={(e) => setText(e.target.value)}
        /* Enter sends; Shift+Enter is a new line, the same bargain the Ask
           composer strikes, so the two do not behave differently. */
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <IconButton aria-label="Ask this" disabled={!text.trim()} onClick={send} sx={{ mb: 0.25 }}>
        <ArrowUpwardRoundedIcon fontSize="small" />
      </IconButton>
    </Stack>
  );
}

HomeComposer.propTypes = { onAsk: PropTypes.func.isRequired };

/**
 * HOME, REDESIGNED (app audit 2026-09-30, 02-now/home). In one screen: how the
 * site did in the days picked against the days before, and the one thing that
 * most needs the owner, one click away.
 *
 *   the site's name and how fresh the numbers are     HomeHeading
 *   What to do's top 3, opens a to-do (S9)        NeedsYou
 *   one metric card: three tiles that swap one chart  MetricCard
 *   the pages and countries for the same days         PagesAndPlaces
 *   "Get started", as one line, until its five are    SetupFoot (the three setup steps alone once the list is
 *   done or hidden                                    hidden; a card under "Tag is live" on a new site)
 *
 * A site that has never sent anything gets one neutral first-day card instead
 * of a page of zeros. While /summary is out the page shows its shape and claims
 * nothing; when it fails, one neutral notice stands where the numbers go and
 * Needs you still shows, from its own read. Every decision is in
 * internals/homeMetrics.js and internals/homeLists.js; this file only places.
 */
const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
};

export default function MainGrid({
  feed,
  view,
  summaryState,
  rangeKey,
  compare,
  live,
  liveStale,
  ws,
  onAsk,
  onRetry,
  refusal = null,
  controls,
  mayTasks = false,
  mayZone = false,
}) {
  // HOME-FIRST-DATA-LIVE: the first event shows up live — any visitor, within one 2 s look.
  const [dismissed, setDismissed] = React.useState(false);
  const [liveShown, setLiveShown] = React.useState(false);
  // "Get started" (owner, 2026-11-12): shown, and its two connections read, until this browser saw all five done or
  // the owner hid it — a put-away list costs an established site no read.
  const [putAway, setPutAway] = React.useState(() => readGetStarted(ws, browserStorage()));
  React.useEffect(() => setPutAway(readGetStarted(ws, browserStorage())), [ws]);
  const setup = useSetup(ws, { pollVerify: liveShown && !dismissed, more: !putAway });
  const startedDone = !putAway && setupProgress(setup.started).allDone;
  React.useEffect(() => {
    if (!startedDone) return;
    rememberGetStarted(ws, browserStorage(), 'done');
    setPutAway('done');
  }, [startedDone, ws]);
  const hideStarted = () => {
    rememberGetStarted(ws, browserStorage(), 'hidden');
    setPutAway('hidden');
  };
  const answered = homeState({ summaryStatus: summaryState, verify: setup.verify });
  const first = useFirstData(ws, { firstDay: answered === 'first-day', dismissed });
  const liveCard = first.state === 'live';
  React.useEffect(() => {
    if (liveCard) setLiveShown(true);
  }, [liveCard]);
  React.useEffect(() => {
    setDismissed(false);
    setLiveShown(false);
  }, [ws]);
  const period = answered === 'ready' ? homePeriod(view, { rangeKey, compare, live }) : null;
  // CVL-921 S11: the likely-bot visits left out of the days on screen, said on the line under the name once read.
  const { data: botRead } = useLiveJson(period?.from && period?.to ? `/bots?ws=${ws}&from=${period.from}&to=${period.to}` : null);
  // S7-2 (Look C): one To do read for the answer banner and the list beside the chart.
  const todos = useHomeTodos(ws);
  // CVL-388 S10: the result's word by the site's type (null until known, or while it needs the owner).
  const { type: siteType, guessed } = useSiteTypeRead(ws);
  // "ok" with no window yet is the first paint before /summary: the page's shape.
  const state = answered === 'ready' && !period ? 'loading' : answered;
  const loading = state === 'loading';

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' }, display: 'flex', flexDirection: 'column', gap: 3 }}>
      <HomeHeading
        name={view.name}
        parts={freshness({ state, view, period, live, liveStale, siteType, bots: botRead?.n ?? null, idle: botRead?.idle ?? null })}
        controls={state === 'first-day' ? null : controls}
        hold={loading}
      />
      {/* CVL-519 slice 2 (§2b): a monthly (7 days) or weekly (2 days) review just made, under the site name. */}
      {state === 'first-day' ? null : <ReviewHomeLine ws={ws} />}
      {/* S7-2: on a computer the live link sits in the filter bar (ShellFilters); a phone keeps it here. */}
      {/* CVL-445 (/demo CLS): the chip's row is held while its first answer loads, so the numbers do not move down. */}
      {state === 'first-day' ? null : <Box sx={{ display: { xs: 'block', md: 'none' }, minHeight: LOOK_C.tap }}><LiveChip ws={ws} /></Box>}
      {/* A tag that sent and has gone quiet: amber, over the numbers it explains. */}
      {state !== 'first-day' ? <InstallVerifyNote ws={ws} data={setup.verify} /> : null}
      {/* CVL-921 S9: the clock most of the people on screen are on, offered once to the owner or an admin. */}
      {state === 'ready' ? <ZoneLine ws={ws} view={view} current={reportZone()} browser={browserZone()} mayChange={mayZone} /> : null}
      {onAsk ? <HomeComposer onAsk={onAsk} /> : null}
      {liveCard ? <TagLiveCard events={first.events} onDismiss={() => setDismissed(true)} /> : null}
      {/* CVL-500 B: the first crawl's state and counts, on the first day and after (until a second crawl). */}
      <FirstAuditLine ws={ws} place="home" />
      {state === 'first-day' ? (
        liveCard ? (
          // The tag just went live: the green card above says so, and the list carries on to what is next.
          putAway ? null : <GetStartedCard items={setup.started} onHide={hideStarted} />
        ) : (
          <FirstDayCard ws={ws} items={setup.started} verify={setup.verify} siteUrl={setup.siteUrl} snippet={setup.snippet} onRecheck={setup.recheck} />
        )
      ) : (
        <>
          <HomeAnswer todos={todos} />
          {/* CVL-388 S38: past the month's visits, one card here and nowhere else (no banner on every room). */}
          <VisitsLimitCard ws={ws} />
          {state === 'refused' ? (
            <>
            <NeedsYou ws={ws} mayTasks={mayTasks} todos={todos} />
            {/* CVL-582 S17c GATE 8: a range over an archived month; its sentence names the months and the way out. */}
            <TooSlowCard line={refusal?.line ?? ''} read={refusal} />
            </>
          ) : state === 'failed' ? (
            <>
            <NeedsYou ws={ws} mayTasks={mayTasks} todos={todos} />
            <KeepOutBanner ws={ws} mayMark={mayTasks} />
            <Card variant="outlined" component="section" role="status" aria-label="Your numbers">
              <Typography component="h2" variant="subtitle2" sx={{ fontWeight: 600 }}>
                We can’t reach your numbers right now.
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
                Nothing is lost, and nothing you did caused it.
              </Typography>
              {onRetry ? (
                <Button variant="outlined" size="small" onClick={onRetry} sx={{ mt: 1.5 }}>
                  Try again
                </Button>
              ) : null}
            </Card>
            </>
          ) : (
            <>
              <MetricCard ws={ws} period={period} cards={feed?.cards ?? []} loading={loading} siteType={siteType} guessed={guessed} onNavigate={controls?.onNavigate} aside={hasNeedsCard(todos) ? <NeedsYou ws={ws} mayTasks={mayTasks} todos={todos} /> : null} />
              {/* CVL-388: the owner's own visits, kept out with one tap (asked once per browser). S7-2: under the numbers,
                  so the answer sits right above the tiles (approved 01). */}
              <KeepOutBanner ws={ws} mayMark={mayTasks} />
              <PagesAndPlaces ws={ws} view={view} loading={loading} siteType={siteType} />
            </>
          )}
          {/* The five until this browser saw them done or hid them; Hide only once the three setup steps are done
              (a missing tag is not something to hide), after which the as-built three-step line is all that can show. */}
          {loading ? null : putAway ? (
            <SetupFoot items={setup.items} />
          ) : (
            <SetupFoot items={setup.started} onHide={setupProgress(setup.items).allDone ? hideStarted : null} />
          )}
        </>
      )}
      <Copyright sx={{ my: 2 }} />
    </Box>
  );
}

MainGrid.propTypes = {
  compare: PropTypes.bool,
  controls: PropTypes.object,
  mayTasks: PropTypes.bool,
  mayZone: PropTypes.bool,
  feed: PropTypes.object,
  live: PropTypes.object,
  liveStale: PropTypes.bool,
  onAsk: PropTypes.func,
  onRetry: PropTypes.func,
  refusal: PropTypes.shape({ line: PropTypes.string, months: PropTypes.arrayOf(PropTypes.string) }),
  rangeKey: PropTypes.string,
  summaryState: PropTypes.oneOf(['loading', 'ok', 'failed', 'refused']),
  view: PropTypes.object.isRequired,
  ws: PropTypes.string,
};
