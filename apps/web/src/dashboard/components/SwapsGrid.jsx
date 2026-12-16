import * as React from 'react';
import PropTypes from 'prop-types';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { connectCall } from '../internals/connect-call';
import { setConnectAnswer, useConnectRead } from '../internals/useConnectRead';
import {
  PREVIEW_HOURS,
  REACH_MINUTES,
  hostOf,
  isPaused,
  loadErrorCopy,
  reachLine,
  swapRefusal,
} from '../internals/swaps-logic';
import { draftFromRow, emptyDraft, formField, readDraft } from '../internals/swaps-draft';
import { readSiteCheck, siteCheckCopy, siteOk as siteOkOf } from '../internals/swaps-reads';
import ExperimentResults from './ExperimentResults';
import SwapBuilder from './swaps/SwapBuilder';
import SwapList from './swaps/SwapList';
import SwapSiteCheck from './swaps/SwapSiteCheck';
import TestBuilder from './swaps/TestBuilder';
import TestList from './swaps/TestList';
import { DeleteDialog, PausedCard, SwapsLoading } from './swaps/SwapBits';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

// SWAPS, REDESIGNED (app audit 2026-09-30, 05-grow/swaps). One job: change one
// part of a page for a group of people, switch it on and off, and KNOW whether
// the site is actually showing it.
//
// THE ROOM READS THE HOMEPAGE BEFORE IT CALLS ANYTHING RUNNING. `enabled` is
// what the owner asked for and `in_tag` is what is in the file the site key
// selects; neither says anybody loads that file. GET /connect/install/detect
// does (`swap_ready`), and until it answers no row claims anything about the
// site. Running is neutral: a swap that runs is not a win.
//
// NOTHING IS SAVED LIVE BY DEFAULT WITHOUT SAYING SO. The panel offers "Save and
// switch on" and "Save, keep it off"; a switched-off swap can be seen on the
// [removed when published: a note that named a real site or a private business detail]
// internals/swaps-logic.js, swaps-draft.js and swaps-reads.js.

/** C26: a revisit inside this long sends no read; after it, the kept answer shows while it reads again. */
const SWAPS_FRESH_MS = 60_000;

export default function SwapsGrid({ ws, wsName, onNavigate }) {
  // C26: the swaps and the site check read through the shared cache, so a revisit paints them at once and reads
  // again behind them. A save writes its answer straight into the kept one (setRes below).
  const swapsPath = ws ? `/connect/swaps?ws=${ws}` : null;
  const swapsRead = useConnectRead(swapsPath, { freshMs: SWAPS_FRESH_MS });
  const detectRead = useConnectRead(ws ? `/connect/install/detect?ws=${ws}` : null, { freshMs: SWAPS_FRESH_MS });
  const res = swapsRead.res;
  const detect = detectRead.res;
  const setRes = React.useCallback((next) => setConnectAnswer(swapsPath, next), [swapsPath]);
  const [busy, setBusy] = React.useState('');
  const [flash, setFlash] = React.useState(null);
  const [problem, setProblem] = React.useState(null);
  const [pauseNote, setPauseNote] = React.useState('');
  const [panel, setPanel] = React.useState(null);
  const [panelError, setPanelError] = React.useState(null);
  const [del, setDel] = React.useState(null);
  const [testPanel, setTestPanel] = React.useState(false);

  // Read again from scratch: the page shows its waiting state meanwhile, as before.
  const load = swapsRead.retry;
  const check = detectRead.retry;

  React.useEffect(() => {
    setPanel(null);
    setFlash(null);
    setProblem(null);
    setPauseNote('');
  }, [ws]);

  const data = res?.status === 200 ? res.body : null;
  const rows = data?.swaps ?? [];
  const paused = isPaused(data);
  const host = hostOf(data?.site_url) || wsName;
  const site = readSiteCheck(detect);
  const siteOk = siteOkOf(site);
  const scale = typeof data?.max_live === 'number' && rows.length > data.max_live;
  const siteCopy = siteCheckCopy(site, { host, rows: rows.length, snippet: data?.snippet ?? null });

  const act = async (label, body) => {
    setBusy(label);
    setProblem(null);
    const r = await connectCall('/connect/swaps', { method: 'POST', body: { ws, ...body } });
    setBusy('');
    if (r.status === 200 && r.body) {
      if (Array.isArray(r.body.swaps)) setRes((prev) => ({ status: 200, body: { ...prev?.body, ...r.body } }));
      return { ok: true, body: r.body };
    }
    return { ok: false, body: r.body };
  };

  const open = (row) => {
    setPanelError(null);
    setPanel(row ? { draft: { ...draftFromRow(row), nameTouched: true }, row } : { draft: emptyDraft(), row: null });
  };

  const save = async (enabled) => {
    const { draft, row } = panel;
    const read = readDraft({ ...draft, name: draft.nameTouched ? draft.name : '' }, { enabled });
    if (!read.ok) return setPanelError({ field: read.field, because: read.because });
    setPanelError(null);
    const r = await act('save', read.body);
    if (!r.ok) return setPanelError({ field: formField(r.body?.field) ?? 'footer', because: swapRefusal(r.body) });
    setPanel(null);
    const id = r.body?.swap_id ?? row?.id;
    let text;
    if (row) text = `Changes saved. ${row.enabled ? reachLine({ on: true, siteOk, host, it: 'them' }) : 'It is switched off, so nobody sees them.'}`;
    else if (enabled) text = `Saved and switched on. ${reachLine({ on: true, siteOk, host })}`;
    else text = 'Saved, switched off. Nobody sees it until you switch it on.';
    setFlash({ id, text: text.trim() });
    return undefined;
  };

  const toggle = async (row, on) => {
    const r = await act(`e-${row.id}`, { action: on ? 'enable' : 'disable', id: row.id });
    if (!r.ok) return setProblem(swapRefusal(r.body));
    setFlash({ id: row.id, text: `${on ? 'Switched on.' : 'Switched off.'} ${reachLine({ on, siteOk, host })}`.trim() });
    return undefined;
  };

  const remove = async (row) => {
    const r = await act(`d-${row.id}`, { action: 'delete', id: row.id });
    setDel(null);
    if (!r.ok) return setProblem(swapRefusal(r.body));
    setFlash({ id: 'list', text: `Deleted “${row.name}”.` });
    return undefined;
  };

  const preview = async (row) => {
    // Opened inside the click so the browser lets it through; pointed at the
    // link once the server has signed it.
    const win = typeof window !== 'undefined' ? window.open('', '_blank') : null;
    const r = await act(`p-${row.id}`, { action: 'preview', id: row.id });
    if (r.ok && typeof r.body?.url === 'string') {
      if (win) {
        win.opener = null;
        win.location.href = r.body.url;
      } else {
        window.location.assign(r.body.url);
      }
      setFlash({ id: row.id, text: `Opened ${host} with this swap shown to you alone, for ${PREVIEW_HOURS} hours.` });
      return;
    }
    win?.close();
    setFlash({ id: row.id, text: swapRefusal(r.ok ? { error: 'preview_unavailable' } : r.body), warn: true });
  };

  const launchTest = async (t) => {
    const r = await act(`l-${t.id}`, { action: 'test_launch', id: t.id });
    if (!r.ok) return setProblem(swapRefusal(r.body));
    setFlash({ id: 'list', text: `Launched “${t.name}”. ${reachLine({ on: true, siteOk, host })}`.trim() });
    return undefined;
  };

  const stopTest = async (t) => {
    const r = await act(`s-${t.id}`, { action: 'test_stop', id: t.id });
    if (!r.ok) return setProblem(swapRefusal(r.body));
    setFlash({ id: 'list', text: `Paused “${t.name}”. Everyone sees the original from their next page.` });
    return undefined;
  };

  const pause = async (on) => {
    const r = await act('pause', { action: on ? 'pause' : 'resume' });
    if (!r.ok) return setProblem(swapRefusal(r.body));
    // The delay is said only when visitors were seeing swaps at all.
    if (siteOk === true) setPauseNote(on ? reachLine({ on: false, siteOk, host, it: 'changes' }) : `Changes reach visitors again within ${REACH_MINUTES} minutes.`);
    else setPauseNote('');
    return undefined;
  };

  const err = res && res.status !== 200 ? loadErrorCopy(res.status, wsName) : null;
  const goSettings = () => onNavigate?.('settings');

  let body;
  if (err) {
    body = (
      <Card variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Typography variant="body2" sx={{ maxWidth: '80ch' }}>{err.text}</Typography>
        {err.retry ? <Button size="small" variant="outlined" onClick={load} sx={{ mt: 1.5 }}>Try again</Button> : null}
      </Card>
    );
  } else if (!data) {
    body = <SwapsLoading />;
  } else {
    body = (
      <Stack spacing={2}>
        {paused ? <PausedCard state={data} count={rows.length} host={host} busy={busy !== ''} note={pauseNote} onResume={() => pause(false)} /> : null}
        <SwapSiteCheck
          check={site}
          copy={siteCopy}
          compact={paused || scale}
          onRecheck={check}
          onSettings={goSettings}
        />
        <TestList tests={data.tests} busy={busy !== ''} onPreview={preview} onLaunch={launchTest} onStop={stopTest} />
        <SwapList
          state={data}
          rows={rows}
          paused={paused}
          scale={scale}
          siteOk={siteOk}
          okCopy={siteCopy?.tone === 'ok' ? siteCopy.title : null}
          host={host}
          busy={busy}
          flash={flash}
          problem={problem}
          pauseNote={paused ? '' : pauseNote}
          onRecheck={check}
          onToggle={toggle}
          onEdit={open}
          onPreview={preview}
          onDelete={setDel}
          onPause={() => pause(true)}
        />
      </Stack>
    );
  }

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Box
        component="header"
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' },
          columnGap: 3,
          rowGap: 0.25,
          alignItems: 'center',
          mb: 2,
        }}
      >
        <Typography component="h2" variant="h6" sx={{ gridColumn: 1, overflowWrap: 'anywhere' }}>
          {ROOMS.swaps.heading} — {wsName}
        </Typography>
        <Typography variant="caption" sx={{ gridColumn: 1, color: 'text.secondary', display: 'block' }}>
          {ROOMS.swaps.subtitle}. A change alters what a page says; it does not
          tell you whether the change helped.
        </Typography>
        {err ? null : (
          <Box sx={{ gridColumn: { xs: 1, sm: 2 }, gridRow: { xs: 3, sm: '1 / span 2' }, mt: { xs: 1.25, sm: 0 } }}>
            <Button variant="contained" startIcon={<AddRoundedIcon />} disabled={!data || busy !== ''} onClick={() => open(null)}>
              New swap
            </Button>
            <Button variant="outlined" disabled={!data || busy !== ''} onClick={() => setTestPanel(true)} sx={{ ml: 1 }}>
              New test
            </Button>
          </Box>
        )}
      </Box>
      {body}
      {/* WHAT A RUNNING EXPERIMENT SHOWS, under the swaps it is made of — drawn
          [removed when published: a note that named a real site or a private business detail] */}
      <ExperimentResults ws={ws} />
      <Copyright sx={{ my: 4 }} />
      {panel ? (
        <SwapBuilder
          ws={ws}
          state={data}
          draft={panel.draft}
          edit={Boolean(panel.row)}
          editOn={Boolean(panel.row?.enabled)}
          onDraft={(draft) => setPanel((p) => ({ ...p, draft }))}
          error={panelError}
          busy={busy === 'save'}
          host={host}
          siteOk={siteOk}
          onSave={save}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {testPanel ? (
        <TestBuilder
          ws={ws}
          onClose={() => {
            setTestPanel(false);
            load();
          }}
          onPreview={preview}
          onLaunched={(body) => {
            setTestPanel(false);
            if (Array.isArray(body?.swaps)) setRes({ status: 200, body });
            setFlash({ id: 'list', text: `Test launched. ${reachLine({ on: true, siteOk, host })}`.trim() });
          }}
        />
      ) : null}
      <DeleteDialog
        row={del}
        host={host}
        siteOk={siteOk}
        busy={busy !== ''}
        onCancel={() => setDel(null)}
        onOff={async () => {
          const row = del;
          setDel(null);
          await toggle(row, false);
        }}
        onDelete={() => remove(del)}
      />
    </Box>
  );
}

SwapsGrid.propTypes = {
  onNavigate: PropTypes.func,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
