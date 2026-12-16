import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { windowReady } from '../internals/data/calendar';
import { LiveState } from '../internals/useLiveJson';
import { SEVERITIES } from '../internals/severity';
import { signOut } from '../internals/auth';
import { allZero, finishDelta } from '../internals/funnelInsights';
import { MAX_FUNNEL_STEPS } from '../internals/funnelLimits';
import {
  FUNNEL_WINDOW_NOTE,
  funnelDevice,
  funnelWindow,
  isAbort,
  readFunnel,
  readFunnelKeys,
} from '../internals/funnelReads';
import {
  brokenLine,
  canSave,
  deleteRefusal,
  deletedLine,
  editorSteps,
  funnelsPageMode,
  isDirty,
  isSuggested,
  measurableSteps,
  moveStep,
  newFunnelDraft,
  savePlan,
  suggestionToCreate,
  unkeptSuggestions,
} from '../internals/funnelStore';
import {
  KEEP_CAPTION,
  ONE_STEP_LINE,
  applyRepair,
  compareLine,
  funnelTabs,
  repairFor,
  allZeroLine, pageBuiltFunnel, sentOrWaiting, showDevices,
  isMainFunnel,
  needsFixingFunnels,
  stepNames, tooBigLine,
  windowCaption,
} from '../internals/funnelPage';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';
import FunnelDevices from './FunnelDevices';
import FunnelNeedsFixing from './FunnelNeedsFixing';
import TooSlowCard from './TooSlowCard';
import { didText } from '../internals/eventNames';
import { countKey, funnelSeed, keep, kept, keysKey, sameSteps, useFunnelList, useStepsLink } from '../internals/funnelKept';
import { funnelActionCall, funnelFailureLine, outcomeOf } from '../internals/funnelApi';
import FunnelBroken from './FunnelBroken';
import { ROOM_PAGES } from './roomTable';
import FunnelChart from './FunnelChart';
import FunnelDeleteDialog, { FunnelDeleteButton } from './FunnelDeleteDialog';
import FunnelsList from './FunnelsList';
import FunnelSkeleton, { FunnelLoadError } from './FunnelSkeleton';
import { FirstFunnel, FunnelEditor, StepWords, Suggestions } from './FunnelPicker';

// FUNNELS, REDESIGNED (app audit 2026-09-30, 04-understand/funnels, critic
// round 2 passed). One card: the saved funnels as tabs, the steps in words, the
// device buttons, the headline, the most-lost line and the step table; the step
// editor folds behind "Edit steps". The open funnel and the device live in the
// URL (&funnel=, &device=), so a reload, Back and a link open the same view.
//
// FUNNELS ARE THE WORKSPACE'S (migration 0115), read and written through the
// connect service; the counting is buildFunnelSql on the read server. Saving a
// funnel changes nothing about how it is measured, which is why an unsaved edit
// is counted exactly like a saved one.
//
// KEPT FROM THE FIX BATCH (PRs 364 and 368): /funnel-keys (never /analytics), the
// 90-day cap, every read called off by a newer one, one read on load through
// windowReady, the Tablet button, broken steps named with
// "Edit it", one rounding (funnelPage / funnelInsights).

export default function FunnelsGrid({ ws, wsName, cal, rangeKey, custom, onNavigate, onRangeChange = null, compare, rosterStatus, params }) {
  // Counted over 90 days at most: the last 90 of a longer range (funnelReads).
  const picked = cal.windowOf(rangeKey, custom);
  const win = funnelWindow(picked.start, picked.end);
  const { start, end } = win;
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const windowDays = end - start + 1;
  const priorAvailable = start - windowDays >= 0;
  const priorFrom = cal.dateOfIndex(start - windowDays);
  const priorTo = cal.dateOfIndex(start - 1);
  const ready = windowReady(cal, rosterStatus);
  const priorWin = compare && priorAvailable ? { from: priorFrom, to: priorTo } : null;
  // C27 (funnelKept.js): a revisit's first render paints the kept list, steps and count.
  const [seed] = React.useState(() => funnelSeed({ ws, from, to, funnelId: params?.funnel, device: funnelDevice(params?.device), prior: priorWin }));

  // `keys` since the range began (the picker), `ever` every key the site has
  // sent us. null until it answers or when it failed — then nothing is broken.
  const [sentKeys, setSentKeys] = React.useState(seed.keys);
  const { funnels, listState, setListState, loadOutcome, suggestions, reload } = useFunnelList(ws, seed);
  const [isNew, setIsNew] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [name, setName] = React.useState(seed.name);
  const [steps, setSteps] = React.useState(seed.steps);
  const [debouncedSteps, setDebouncedSteps] = React.useState(seed.steps);
  const [result, setResult] = React.useState(seed.count?.body ?? null); // { steps, medianSeconds, convertedEnd }
  const [prior, setPrior] = React.useState(seed.count?.priorSteps ?? null);
  const [countedAt, setCountedAt] = React.useState(seed.count?.at ?? null);
  const seeding = React.useRef(false); // steps the page set (a funnel opened, a first draft) are counted at once
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [again, setAgain] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState(null);
  // The funnel the delete dialog is asking about, what it last refused with, and the toast.
  const [doomed, setDoomed] = React.useState(null);
  const [deleteFailure, setDeleteFailure] = React.useState(null);
  const [toast, setToast] = React.useState('');

  const ever = sentKeys?.ever ?? null;
  const eventKeys = sentKeys?.keys ?? [];
  const tabs = funnelTabs(funnels, ever);
  // CVL-388 S16: funnels that can never count are listed under "Needs fixing", not as tabs.
  const fixing = needsFixingFunnels(funnels);
  const hasMain = funnels.some(isMainFunnel); // the main funnel replaces the suggestion cards
  const mode = funnelsPageMode(funnels, suggestions, listState);
  const firstFunnel = mode === 'first-funnel-suggested' || mode === 'first-funnel-blank';
  // URL: the open funnel (else the one holding ?steps=, S9-4; else the first tab, the main funnel) and the device.
  const openable = (id) => tabs.some((t) => t.id === id) || fixing.some((f) => f.id === id);
  const { openId, askedLine } = useStepsLink(params, funnels, listState, (draft, name) => { seeding.current = true; startNew(draft); if (name) setName(name); }, openable, tabs[0]?.id ?? fixing[0]?.id ?? null, ws);
  const selected = isNew || firstFunnel ? null : (funnels.find((f) => f.id === openId) ?? null);
  const main = isMainFunnel(selected);
  const device = funnelDevice(params?.device);
  const editAfterOpen = React.useRef(null), shownId = React.useRef(undefined);
  const go = (next) => onNavigate?.('funnels', { ...(next.funnel ? { funnel: next.funnel } : {}), ...(next.device && next.device !== 'all' ? { device: next.device } : {}) });

  // NOT /analytics. A newer range or workspace calls the older read off, and
  // nothing is read until the window is the site's own (calendar.js windowReady).
  React.useEffect(() => {
    if (!ready) return undefined;
    const ctrl = new AbortController();
    setSentKeys(kept(keysKey(ws, from, to)) ?? null);
    readFunnelKeys(ws, from, to, { signal: ctrl.signal }).then(
      (keys) => {
        if (keys) keep(keysKey(ws, from, to), keys);
        if (!ctrl.signal.aborted) setSentKeys(keys);
      },
      () => {
        /* unknown: the picker falls back to the funnel's own steps, nothing is called broken */
      },
    );
    return () => ctrl.abort();
  }, [ws, from, to, ready]);

  // A site switch closes a new funnel left open (the list and suggestions: useFunnelList).
  React.useEffect(() => setIsNew(false), [ws]);

  // The open funnel's steps seed the editor; switching funnel folds it away.
  React.useEffect(() => {
    if (isNew || firstFunnel) { shownId.current = undefined; return; }
    setName(selected?.name ?? '');
    const next = editorSteps(selected);
    setSteps((prev) => {
      if (sameSteps(prev, next)) return prev;
      seeding.current = true;
      return next;
    });
    if (selected?.id === shownId.current) return; // folded only when another funnel opens; "Edit it" opens it out
    shownId.current = selected?.id;
    const edit = Boolean(selected) && editAfterOpen.current === selected.id;
    setEditing(edit);
    if (edit) editAfterOpen.current = null; // a funnel shown on the way there (the URL settling) does not consume it
  }, [selected, isNew, firstFunnel]); // eslint-disable-line react-hooks/exhaustive-deps

  // A first funnel opens with the editor already out: step 1 is a page view
  // when the site sends one. Re-seeded when the keys land, until it is touched.
  const pristine = steps.every((s) => !s.event);
  React.useEffect(() => {
    if (!firstFunnel || !pristine) return;
    seeding.current = true;
    setSteps(newFunnelDraft(eventKeys));
  }, [firstFunnel, sentKeys]); // eslint-disable-line react-hooks/exhaustive-deps

  // Typing in the step inputs settles for 400ms before we count again; steps the page set do not wait.
  React.useEffect(() => {
    if (seeding.current) {
      seeding.current = false;
      setDebouncedSteps(steps);
      return undefined;
    }
    const t = setTimeout(() => setDebouncedSteps(steps), 400);
    return () => clearTimeout(t);
  }, [steps]);

  const usable = measurableSteps(steps);
  // The steps ON SCREEN, so an edit that fixes a broken step clears the line.
  const pageBuilt = pageBuiltFunnel(selected), sentHere = sentOrWaiting(ever, pageBuilt);
  const broken = brokenLine(usable.map((s) => s.event), sentHere);
  const settledBroken = Boolean(brokenLine(measurableSteps(debouncedSteps).map((s) => s.event), sentHere));

  // Count the settled steps, the window and the device; with compare on, the
  // prior same-length window too. A newer count CALLS OFF the previous one.
  // Nothing is asked before the window is the site's own, for one step, or for
  // steps the site has never sent (they can only count zero).
  React.useEffect(() => {
    const measured = measurableSteps(debouncedSteps);
    if (!ready || measured.length < 2 || settledBroken) {
      setResult(null);
      setPrior(null);
      setLoading(false);
      return undefined;
    }
    const ctrl = new AbortController();
    // C27: a count kept for exactly these steps shows at once and is read again behind it.
    const key = countKey(ws, from, to, measured, device, priorWin);
    const hit = kept(key);
    if (hit) {
      setResult(hit.body);
      setPrior(hit.priorSteps);
      setCountedAt(hit.at);
    }
    setLoading(!hit);
    setError(false);
    readFunnel({ ws, from, to, steps: measured, device, prior: priorWin }, { signal: ctrl.signal }).then(
      ({ body, priorSteps }) => {
        const at = new Date();
        keep(key, { body, priorSteps, at });
        if (ctrl.signal.aborted) return;
        setResult(body);
        setPrior(priorSteps);
        setCountedAt(at);
        setLoading(false);
      },
      (err) => {
        if (ctrl.signal.aborted || isAbort(err)) return;
        setError(!hit); // a failed read again keeps the kept count on screen
        setLoading(false);
      },
    );
    return () => ctrl.abort();
    // priorFrom/priorTo travel with from/to.
  }, [ws, from, to, debouncedSteps, device, compare, ready, settledBroken, again]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (action, payload) => {
    setBusy(true);
    const res = await funnelActionCall(ws, action, payload);
    const outcome = outcomeOf(res);
    setBusy(false);
    if (outcome !== 'ok') {
      setFailure(funnelFailureLine(outcome, res?.body));
      return null;
    }
    setFailure(null);
    return res.body?.funnel ?? {};
  };
  const openFunnel = (id, edit = false) => {
    editAfterOpen.current = edit ? id : null;
    setIsNew(false);
    setFailure(null);
    go({ funnel: id, device });
  };
  const editFixing = (id) => (id === openId && selected ? setEditing(true) : openFunnel(id, true)); // "Edit it", Needs fixing

  // The sequence lives in funnelStore.savePlan, so "does saving a suggestion
  // actually adopt it?" is settled by a test rather than by reading this.
  const save = async () => {
    const plan = savePlan(selected, name, steps);
    if (plan.error) return setFailure(plan.error);
    let made = null;
    for (const { action, payload } of plan.calls) {
      made = await act(action, payload);
      if (!made) return undefined;
    }
    await reload();
    setEditing(false);
    if (!selected && made?.id) openFunnel(made.id);
    else setIsNew(false);
    return undefined;
  };
  const askDelete = (funnel) => {
    setDeleteFailure(null);
    setDoomed(funnel);
  };
  const remove = async (funnel) => {
    setDeleteFailure(null);
    setBusy(true);
    const res = await funnelActionCall(ws, 'delete', { funnel_id: funnel.id });
    setBusy(false);
    if (outcomeOf(res) !== 'ok') {
      setDeleteFailure(deleteRefusal(res));
      if (res?.status === 404) await reload();
      return;
    }
    setDoomed(null);
    setFailure(null);
    setEditing(false);
    setName('');
    setSteps([]); // the last funnel gone opens the first-funnel form, which must not hold the deleted one
    setToast(deletedLine(funnel));
    await reload();
    go({ device });
  };
  const keepSelected = async () => {
    if (await act('accept', { funnel_id: selected.id })) await reload();
  };
  const keepSuggestion = async (suggestion) => {
    const made = await act('create', suggestionToCreate(suggestion, funnels));
    if (!made) return;
    await reload();
    if (made.id) openFunnel(made.id);
  };
  const sortPages = onNavigate && ROOM_PAGES.includes('page-types') ? () => onNavigate('page-types', { lane: 'needs_you' }) : null;
  const startNew = (draft = newFunnelDraft(eventKeys)) => {
    setIsNew(true);
    setEditing(true);
    setName('');
    setSteps(draft);
    setFailure(null);
  };
  const cancel = () => {
    setFailure(null);
    if (isNew) return setIsNew(false);
    setName(selected?.name ?? '');
    setSteps(editorSteps(selected));
    return setEditing(false);
  };
  const repair = repairFor(usable, sentHere);
  const doRepair = () => {
    setSteps(applyRepair(steps, repair));
    setEditing(true);
  };

  // CVL-388 S16: a count refused for size or time ({ refused }) has no steps and is said, never spun.
  const refused = result?.refused ?? null;
  const counts = refused ? null : (result?.steps ?? null);
  const showPrior = compare && !allZero(prior) && prior?.length === counts?.length;
  const headDelta = showPrior ? finishDelta(counts, prior) : null;
  const dirty = isDirty(selected, steps, name);
  const deviceShown = showDevices(!broken && !editing && !isNew && !firstFunnel, counts, device);
  const first = stepNames(usable)[0], zeroLine = allZeroLine({ waiting: pageBuilt, belowFloor: suggestions.belowFloor }) ?? `No one ${first ? didText(first) : 'did that'} in this range — check the event name or widen the range.`;

  const editor = (editing || isNew || firstFunnel) && (
    <FunnelEditor
      isNew={!selected}
      selected={selected}
      name={name}
      onName={setName}
      steps={steps}
      onStepChange={(i, patch) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
      onAddStep={() => steps.length < MAX_FUNNEL_STEPS && setSteps([...steps, { event: '', path: '' }])}
      onMoveStep={(i, at) => setSteps(moveStep(steps, i, at))}
      onRemoveStep={(i) => setSteps(steps.filter((_, j) => j !== i))}
      eventKeys={eventKeys}
      sent={sentHere}
      dirty={Boolean(selected) && dirty}
      canSave={canSave(selected, dirty, steps)}
      busy={busy}
      onSave={save}
      onCancel={tabs.length > 0 ? cancel : null}
      onDelete={askDelete}
      failure={failure}
    />
  );

  const answer = (
    <>
      {askedLine && <Typography variant="body2" data-note="asked-step" sx={{ mb: 1 }}>{askedLine}</Typography>}
      {broken && <FunnelBroken line={broken} editing={editing || isNew} repair={repair} onEdit={() => setEditing(true)} onRepair={doRepair} />}
      {!broken && usable.length < 2 && <EmptyState>{ONE_STEP_LINE}</EmptyState>}
      {!broken && usable.length >= 2 && refused && (
        <TooSlowCard
          line={refused === 'too_big' ? tooBigLine(result, selected != null && !dirty) : FUNNEL_WORDS.tooSlow}
          read={result} rangeKey={rangeKey}
          onRangeChange={refused === 'too_big' && !result.yesterday ? null : onRangeChange}
        />
      )}
      {!broken && usable.length >= 2 && !refused && <LiveState error={error} loading={loading || (!counts && !error)} what="funnels need" shape="table" onRetry={() => setAgain((n) => n + 1)} />}
      {!broken && !loading && !error && counts && allZero(counts) && <EmptyState>{zeroLine}</EmptyState>}
      {!broken && !loading && !error && counts && !allZero(counts) && (
        <FunnelChart
          counts={counts}
          rows={usable}
          medianSeconds={result?.medianSeconds}
          convertedEnd={result?.convertedEnd}
          device={device}
          countedAt={countedAt} stored={Boolean(result?.stored)}
          headDelta={headDelta}
          compareText={showPrior ? compareLine({ counts, prior, priorFrom, priorTo }) : compare && result?.priorFailed ? compareLine({ failed: true }) : null}
          prior={showPrior ? prior : null}
          ws={ws}
          from={from}
          to={to}
          onNavigate={onNavigate}
        />
      )}
    </>
  );

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        Funnels — {wsName}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
        {windowCaption(from, to)}
        {win.clamped && ` ${FUNNEL_WINDOW_NOTE}`}
      </Typography>
      <Stack spacing={2}>
        {mode === 'unknown' && <FunnelSkeleton />}
        {mode === 'unloadable' && (
          <FunnelLoadError
            outcome={loadOutcome}
            onRetry={() => {
              setListState('loading');
              reload();
            }}
            onSignIn={() => signOut().finally(() => window.location.reload())}
          />
        )}
        {firstFunnel && (
          <FirstFunnel view={unkeptSuggestions(suggestions, funnels)} onKeep={keepSuggestion} onSort={sortPages} busy={busy}>
            {editor}
            {answer}
          </FirstFunnel>
        )}
        {mode === 'measured' && (
          <Card variant="outlined" sx={{ p: 0, display: 'flex', flexDirection: { xs: 'column', md: 'row' } }}>
            <FunnelsList tabs={tabs} funnels={funnels} sent={ever} selectedId={isNew ? null : openId} onOpen={openFunnel} onNew={() => startNew()} busy={busy} />
            <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 }, flex: 1, minWidth: 0 }}>
              {!isNew && (
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ justifyContent: 'space-between', alignItems: { md: 'flex-start' } }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5 }}>
                      <StepWords rows={usable} />
                      {!editing && !main && (
                        <Button size="small" startIcon={<EditOutlinedIcon />} onClick={() => setEditing(true)}>
                          Edit steps
                        </Button>
                      )}
                      {!editing && !main && <FunnelDeleteButton funnel={selected} busy={busy} onAsk={askDelete} />}
                    </Box>
                    {main && (
                      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
                        {FUNNEL_WORDS.mainFunnelNote}
                      </Typography>
                    )}
                    {!editing && isSuggested(selected) && !broken && (
                      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 0.75, alignItems: { sm: 'center' } }}>
                        <Button size="small" variant="outlined" disabled={busy} onClick={keepSelected} sx={{ alignSelf: 'flex-start' }}>
                          Keep as mine
                        </Button>
                        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{KEEP_CAPTION}</Typography>
                      </Stack>
                    )}
                    {!editing && failure && (
                      <Typography variant="body2" sx={{ color: SEVERITIES.broken.ink, mt: 1 }}>{failure}</Typography>
                    )}
                  </Box>
                  {deviceShown && <FunnelDevices device={device} onPick={(v) => go({ funnel: openId, device: v })} />}
                </Stack>
              )}
              {editor}
              {answer}
            </Stack>
          </Card>
        )}
        <FunnelNeedsFixing items={fixing} busy={busy} onEdit={editFixing} onDelete={(id) => askDelete(funnels.find((f) => f.id === id))} />
        {mode === 'measured' && !hasMain && <Suggestions view={unkeptSuggestions(suggestions, funnels)} onKeep={keepSuggestion} onSort={sortPages} busy={busy} />}
      </Stack>
      <FunnelDeleteDialog
        funnel={doomed}
        busy={busy}
        failure={deleteFailure}
        onCancel={() => setDoomed(null)}
        onDelete={remove}
        toast={toast}
        onToastClose={() => setToast('')}
      />
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

FunnelsGrid.propTypes = {
  cal: PropTypes.object.isRequired,
  compare: PropTypes.bool,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func,
  onRangeChange: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
