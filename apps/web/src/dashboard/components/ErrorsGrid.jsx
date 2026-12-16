import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Copyright from '../internals/components/Copyright';
import { signOut } from '../internals/auth';
import { CONNECT_BASE } from '../internals/channels-logic';
import { connectCall } from '../internals/connect-call';
import { formatRoute } from '../internals/route';
import { useLiveJson } from '../internals/useLiveJson';
import { LANE_TITLES, broughtBackTo, failureOf, movedTo } from '../internals/errorsCopy';
import { dismissToast, showToast } from '../internals/undoToasts';
import { COPIED_TOAST, KINDS_WATCHED, TRY_AGAIN, errorsTooSlowLine, laneCaption, windowCaption } from '../internals/errorsList';
import CopyWriteUp, { CopySlot } from './errors/CopyWriteUp';
import TooSlowCard from './TooSlowCard';
import { ErrorsFailure, ErrorsSkeleton, ErrorsTabs, Headline } from './errors/ErrorsHead';
import ErrorsLane from './errors/ErrorsLane';
import { OpenIssue } from './errors/IssueList';
import OwnVisitsLane from './errors/OwnVisitsLane';
import RolloutNote, { RolloutLine, useRolloutDismiss } from './errors/RolloutNote';
import SetAsidePile, { bringBackRequests, laneAfter } from './errors/SetAsidePile';
import UnknownLane from './errors/UnknownLane';
import { useMoreRows, withPages } from './errors/useMoreRows';
import { visibleInterval } from '../internals/visible-interval';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

/**
 * The Errors room (Task 18 of the Errors room epic; docs/design/errors-room-2026-09-25.md §9.1,
 * §9.3–§9.5, §4.3, §5.3), redesigned from the app audit 2026-09-30 (03-fix/errors/brief.json).
 *
 * EVERY NUMBER ON THIS PAGE IS THE PAYLOAD'S. `/errors` (apps/web/errors-sql.mjs) reads the stored
 * classifier and lifecycle columns and hands over each issue's `lane`, `part` and place, the lane and
 * group totals and the visits; this file lays them out and the words are internals/errorsCopy.js and
 * internals/errorsList.js. The headline is the `yours` lane's problems that reached people who spent
 * time on the site — the old room called 85 issues a shop's own code when 3 were — and the rest of the
 * lane is said beside it and folded at its end, never hidden.
 *
 * TWO TABS (brief.json change 5): Errors — Yours to fix, Tell the app maker (collapsed), Can't see where it
 * came from (CVL-388 S20, error-lane.ts) — and Not a problem (was Set aside), HEY Screener's reversible column. Each status group lists one page; "Show 25
 * more" reads the next (/errors-rows). Every row outside Set aside copies its write-up in one press.
 *
 * EVERY ACTION CAN BE UNDONE, BECAUSE NONE IS SENT UNTIL THE TOAST CLOSES. Intercom's undo toast,
 * with the write held back for the toast's life rather than reversed after it: an answer to "whose
 * code is this" has no inverse route (it scores the classifier's prediction and may teach a
 * signature every workspace reads — Task 8), so undo has to mean "never sent". Leaving the room, or
 * acting again, sends what is pending, and so does closing the tab (L8: sent with keepalive as the page
 * goes, so nothing is kept in the browser — Q15). `/errors` is cached for a minute, so a row that has been acted
 * on says what was done in place until the next read; no count is adjusted by hand in the meantime.
 */

const without = (map, key) => {
  const { [key]: _gone, ...rest } = map;
  return rest;
};

/**
 * Sends each write in order and stops at the first refusal. Returns null when every one landed, else
 * the sentence for the refusal — told which writes already landed, so an answer that was saved before
 * its bring-back failed is not reported as "nothing was changed" (fix round 1). `call` is the seam;
 * `bodies` collects each landed write's answer, for a caller that words what the server counted.
 */
export async function sendWrites(calls, call = connectCall, bodies = []) {
  const landed = [];
  for (const { path, body } of calls) {
    // eslint-disable-next-line no-await-in-loop -- each write depends on the one before it landing.
    const res = await call(path, { method: 'POST', body });
    const failure = failureOf(res, landed);
    if (failure) return failure;
    landed.push(path);
    bodies.push(res?.body ?? null);
  }
  return null;
}

/**
 * An action shown as done at once and sent when its toast closes; Undo drops it unsent. `onSent`
 * (the issue detail, Task 19) hears each write that landed, with the server's answers, so the page can
 * re-read itself; a sentence it returns is shown — what the server counted, said only once it has.
 * `holding` is the fingerprint whose write is held right now (the page shows it as not sent yet, and
 * offers nothing else meanwhile). `notify` shows a toast with nothing to undo — never over a held one,
 * whose Undo must stay reachable. L8: the toast is the dashboard's one stack (internals/undoToasts.js),
 * focused on its Undo as it appears; its closing — by time or by Close — sends the write.
 */
export function useHeldWrites(ws, onSent) {
  const [done, setDone] = React.useState({});
  const [holding, setHolding] = React.useState(null);
  const held = React.useRef(null); // { fingerprint, local, calls, toastId }
  const sent = React.useRef(onSent);
  sent.current = onSent;

  const flush = React.useCallback(async () => {
    const write = held.current;
    if (!write) return;
    held.current = null;
    setHolding(null);
    dismissToast(write.toastId, { undone: true }); // sent now, so its Undo goes with it
    const bodies = [];
    const failure = await sendWrites(write.calls, connectCall, bodies);
    if (failure) {
      setDone((d) => without(d, write.fingerprint));
      showToast({ message: failure, tone: 'refused' });
    } else {
      const said = sent.current?.(write, bodies);
      if (typeof said === 'string') showToast({ message: said });
    }
  }, []);

  // L8: the tab closing inside the Undo window still sends the held write. Every call goes at once with
  // keepalive (a page that is going cannot wait for one answer before the next).
  // ponytail: a two-call bring-back can land out of order here; a server-side batch route fixes that if it bites.
  React.useEffect(() => {
    const leave = () => {
      const write = held.current;
      held.current = null;
      for (const { path, body } of write?.calls ?? []) connectCall(path, { method: 'POST', body, keepalive: true });
    };
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);

  // A different workspace is a different room: send what was pending for the old one, forget its rows.
  React.useEffect(() => {
    setDone({});
    return () => {
      flush();
    };
  }, [ws, flush]);

  const undo = () => {
    const write = held.current;
    held.current = null;
    setHolding(null);
    if (write) {
      dismissToast(write.toastId, { undone: true });
      setDone((d) => without(d, write.fingerprint));
    }
  };
  const act = (fingerprint, local, message, calls) => {
    flush();
    const toastId = showToast({ message, undo, onClose: flush, focus: true });
    held.current = { fingerprint, local, calls, toastId };
    setHolding(fingerprint);
    setDone((d) => ({ ...d, [fingerprint]: local }));
  };
  const notify = (message) => {
    if (!held.current) showToast({ message });
  };
  return { done, holding, act, undo, notify };
}

export default function ErrorsGrid({ ws, wsName, cal, rangeKey, custom, onNavigate }) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const { data, error, retry, status } = useLiveJson(`/errors?ws=${ws}&from=${from}&to=${to}`);
  // CVL-486: a stored answer's "updated N min ago" moves on with the clock, a minute at a time (not while hidden).
  const [, tick] = React.useReducer((n) => n + 1, 0);
  const snapshotAt = data?.snapshotAt;
  React.useEffect(() => {
    if (!snapshotAt) return undefined;
    return visibleInterval(tick, 60_000);
  }, [snapshotAt]);
  // The writes need the Tasks right (Task 8's routes); a seat without it gets a sentence, not buttons.
  const { data: team, error: teamError, retry: teamRetry } = useLiveJson(`${CONNECT_BASE}/connect/team?ws=${ws}`);
  const you = team?.you;
  const mayAct = you?.role === 'owner' || (you?.rights ?? []).includes('tasks');
  const [tab, setTab] = React.useState('errors');
  React.useEffect(() => setTab('errors'), [ws]);
  // "See what changed" opens the Set aside tab AND moves focus to it, where the dated note leads.
  const pileRef = React.useRef(null);
  const [focusPile, setFocusPile] = React.useState(false);
  React.useEffect(() => {
    if (!focusPile || tab !== 'aside') return;
    pileRef.current?.focus();
    setFocusPile(false);
  }, [focusPile, tab]);
  const showSetAside = () => {
    setTab('aside');
    setFocusPile(true);
  };
  const writes = useHeldWrites(ws);
  const dismissal = useRolloutDismiss(ws, data?.rollout);
  const { extra, more } = useMoreRows(ws, from, to);

  const rangeLabel =
    rangeKey === 'custom' ? `${from} → ${to}` : (cal.ranges.find((r) => r.key === rangeKey)?.label ?? `${from} → ${to}`);

  const issues = withPages(data?.issues, extra);
  const lanes = data?.lanes ?? { yours: 0, appMaker: 0, cantSee: 0, setAside: 0 };
  const counts = data?.statusCounts ?? {};
  const groups = data?.groupCounts ?? null;
  // A payload cached from before the S20 lanes has none of these keys: it counts as nothing, never NaN.
  const errorsN = (lanes.yours ?? 0) + (lanes.appMaker ?? 0) + (lanes.cantSee ?? 0);
  const refYear = Number(String(data?.window?.to ?? '').slice(0, 4)) || new Date().getFullYear();
  // Every row outside Set aside copies its write-up in one press, for a seat that may act; while the room
  // is still asking (/connect/team takes 2–3 s), the button's place is kept so no row reflows.
  let renderCopy = null;
  if (mayAct) renderCopy = (it) => <CopyWriteUp it={it} ws={ws} from={from} to={to} onCopied={() => writes.notify(COPIED_TOAST)} />;
  else if (!team && !teamError) renderCopy = () => <CopySlot />;
  const lane = (key, extraProps = {}) => ({
    issues, total: lanes[key], counts: groups?.[key] ?? null, statusCounts: counts[key], more, renderCopy, refYear, ...extraProps,
  });

  const answer = (it, owner) =>
    writes.act(it.fingerprint, { kind: 'answered', owner }, movedTo(owner), [
      { path: '/connect/errors/answer', body: { ws, fingerprint: it.fingerprint, owner } },
    ]);
  const bringBack = (it, owner) => {
    const lane = laneAfter(it, owner);
    writes.act(it.fingerprint, { kind: 'back', lane }, broughtBackTo(lane), bringBackRequests(ws, it, owner));
  };
  // Every row's title opens that error's page (Task 19): `#/errors?issue=<fingerprint>`, the range kept.
  // The href is the room's own route, range and all, so a new tab opens the same view (defaultWs unknown
  // here: the workspace is always written, which parseRoute accepts).
  const openIssue = {
    href: (fingerprint) => formatRoute(
      {
        page: 'errors', ws, rangeKey, compare: null, params: { issue: fingerprint },
        fromIso: rangeKey === 'custom' ? from : null, toIso: rangeKey === 'custom' ? to : null,
      },
      { defaultWs: null },
    ),
    open: (fingerprint) => onNavigate('errors', { issue: fingerprint }),
  };

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        {ROOMS.errors.heading} — {wsName}
      </Typography>
      {/* A2: the payload's own window once it answers; until then, the shell's range. */}
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
        {data && !data.refused ? windowCaption(data.window, data.snapshotAt) : `${rangeLabel} · ${KINDS_WATCHED}`}
      </Typography>
      {!data && !error && <ErrorsSkeleton />}
      {!data && error && (
        <ErrorsFailure status={status} onRetry={retry} onSignIn={() => signOut().finally(() => window.location.reload())} />
      )}
      {/* CVL-388 QA-117: a list refused for time says so (never "couldn't load"), and offers to ask again. */}
      {data?.refused && (
        <Stack spacing={1} sx={{ mt: 2 }}>
          <TooSlowCard line={errorsTooSlowLine(from, to)} read={data} rangeKey={rangeKey} />
          <Button size="small" variant="outlined" onClick={retry} sx={{ alignSelf: 'flex-start' }}>{TRY_AGAIN}</Button>
        </Stack>
      )}
      {data && !data.refused && (
        <OpenIssue.Provider value={openIssue}>
          <Headline data={data} />
          <ErrorsTabs
            tab={tab}
            onTab={setTab}
            errorsN={errorsN}
            setAsideN={lanes.setAside}
            showOrder={tab === 'errors' && errorsN > 0}
            rollout={
              <RolloutLine rollout={data.rollout} timezone={data.window?.timezone} mayAct={mayAct} dismissal={dismissal} onShowSetAside={showSetAside} />
            }
          />
          <Box id="errors-panel" role="tabpanel" aria-labelledby={tab === 'errors' ? 'errors-tab-errors' : 'errors-tab-aside'}>
            {tab === 'errors' ? (
              <>
                <ErrorsLane lane="yours" title={LANE_TITLES.yours} badge {...lane('yours')} />
                <ErrorsLane lane="appMaker" title={LANE_TITLES.appMaker} caption={laneCaption('appMaker', data.stayed?.appMaker)} {...lane('appMaker')} />
                <UnknownLane
                  {...lane('cantSee')}
                  done={writes.done}
                  mayAct={mayAct}
                  rightsKnown={Boolean(team)}
                  rightsFailed={Boolean(teamError)}
                  onAnswer={answer}
                  onRetryRights={teamRetry}
                />
                <OwnVisitsLane visits={data.ownVisits} onNavigate={onNavigate} />
              </>
            ) : (
              <SetAsidePile
                focusRef={pileRef}
                issues={issues.filter((it) => it.lane === 'setAside')}
                total={lanes.setAside}
                reasons={data.setAsideReasons}
                visits={data.window?.visits}
                done={writes.done}
                mayAct={mayAct}
                rightsKnown={Boolean(team)}
                onBringBack={bringBack}
                more={more}
                refYear={refYear}
                note={<RolloutNote rollout={data.rollout} timezone={data.window?.timezone} ws={ws} mayAct={mayAct} dismissal={dismissal} />}
              />
            )}
          </Box>
        </OpenIssue.Provider>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ErrorsGrid.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func.isRequired,
  rangeKey: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
