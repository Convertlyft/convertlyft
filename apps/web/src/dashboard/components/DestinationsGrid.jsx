import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Copyright from '../internals/components/Copyright';
import { connectCall } from '../internals/connect-call';
import { destinationRefusal, thresholdCopy } from '../internals/destinations-logic';
import { savedNote } from '../internals/destinations-view';
import AddPanel from './destinations/AddPanel';
import AddPlaceCard from './destinations/AddPlaceCard';
import DestinationsHeader from './destinations/DestinationsHeader';
import MessageCard from './destinations/MessageCard';
import NotifyPrefsCard from './destinations/NotifyPrefsCard';
import PlacesCard from './destinations/PlacesCard';
import RemoveDialog from './destinations/RemoveDialog';
import SentCard from './destinations/SentCard';
import { CannotRead, DestinationsSkeleton } from './destinations/DestinationsStates';

// DESTINATIONS — where this site's findings go, and whether each place is getting
// them (redesigned from the app audit 2026-09-30, 06-follow-up/destinations).
//
// ORDER BY STATE. With nothing set up: the header, "Add a place", then the
// collapsed "What a message looks like". With places: the header, "Where findings
// go", "What was sent", then the message section.
//
// THE SERVER OWNS EVERY FACT AND EVERY REASON. Counts, windows, limits, refusals and
// the transports' failure sentences all come from `/connect/destinations`; the page
// words them (destinations-view.js) and never composes a reason of its own.
//
// A TEST IS NEVER A MESSAGE. It answers on its own line in its row; the counts come
// from each place's `week`, which the server counts with `reason <> 'test'`.

const SAVED_FOR_MS = 4000;
const READS = ['destinations', 'log', 'sent', 'sent_page'];
const pick = (body) => Object.fromEntries(READS.filter((k) => body && k in body).map((k) => [k, body[k]]));

// C26: each site's last list, kept for this page's life (a sign-out reloads it), so a revisit paints it at once
// and reads again behind it instead of a skeleton every visit. Data is held with the site it belongs to, so a
// site switch never paints (or keeps) another site's list.
const lastData = new Map();
const READY = { name: 'ready', status: 200 };
const LOADING = { name: 'loading', status: null };

export default function DestinationsGrid({ ws, wsName }) {
  const [phase, setPhase] = React.useState(() => (lastData.has(ws) ? READY : LOADING));
  const [held, setHeld] = React.useState(() => ({ ws, data: lastData.get(ws) ?? null }));
  const data = held.ws === ws ? held.data : (lastData.get(ws) ?? null);
  const setData = React.useCallback((next) => setHeld((h) => {
    const value = typeof next === 'function' ? next(h.ws === ws ? h.data : (lastData.get(ws) ?? null)) : next;
    if (value) lastData.set(ws, value);
    return { ws, data: value };
  }), [ws]);
  const [panel, setPanel] = React.useState(null);
  const [busy, setBusy] = React.useState('');
  const [tests, setTests] = React.useState({});
  const [lastTest, setLastTest] = React.useState(null);
  const [notes, setNotes] = React.useState({});
  const [removing, setRemoving] = React.useState(null);
  const [place, setPlace] = React.useState('all');
  const [older, setOlder] = React.useState({ entries: [], page: null, busy: false });
  const [messageOpen, setMessageOpen] = React.useState(false);
  const sentRef = React.useRef(null);
  const messageRef = React.useRef(null);
  // The viewer's offset east of UTC, so the log's days are the viewer's days.
  const tz = -new Date().getTimezoneOffset();

  // A READ NEVER OVERWRITES A WRITE. The shell can mount this page twice in quick
  // succession, so two reads may be in flight; one that answers after an add would
  // put back the list from before it. Every read and every write bumps this, and a
  // read only lands if nothing has happened since it started.
  const version = React.useRef(0);

  const load = React.useCallback(async () => {
    const mine = ++version.current;
    // A kept list stays on screen while this reads again; only a page with nothing to show waits.
    if (!lastData.has(ws)) setPhase(LOADING);
    const res = await connectCall(`/connect/destinations?ws=${ws}&tz_offset=${tz}`);
    if (mine !== version.current) return;
    if (res.status === 200 && res.body) {
      setData(res.body);
      setPhase({ name: 'ready', status: 200 });
    } else {
      setPhase({ name: 'error', status: res.status });
    }
  }, [ws, tz]);

  React.useEffect(() => {
    setData(lastData.get(ws) ?? null);
    setPhase(lastData.has(ws) ? READY : LOADING);
    setPanel(null);
    setTests({});
    setNotes({});
    setPlace('all');
    setMessageOpen(false);
    setOlder({ entries: [], page: null, busy: false });
    load();
  }, [ws, load]);

  const post = async (body) => {
    const res = await connectCall('/connect/destinations', { method: 'POST', body: { ws, tz_offset: tz, ...body } });
    if (res.status === 200) {
      version.current += 1;
      setData((prev) => ({ ...prev, ...pick(res.body) }));
      setPhase({ name: 'ready', status: 200 });
    }
    return res;
  };

  const note = (id, value) => setNotes((n) => ({ ...n, [id]: value }));

  const runTest = async (row) => {
    setTests((t) => ({ ...t, [row.id]: { phase: 'sending' } }));
    const res = await post({ action: 'test', destination_id: row.id });
    const result = res.status === 200
      ? { outcome: res.body?.outcome, reason: res.body?.reason }
      : { outcome: 'failed', reason: destinationRefusal(res.body) };
    setTests((t) => ({ ...t, [row.id]: result }));
    setLastTest(result);
  };

  const addPlace = async (kind, fields) => {
    setBusy('Adding…');
    const res = await post({ action: 'add', kind, ...fields });
    if (res.status !== 200) {
      setBusy('');
      return { ok: false, reason: destinationRefusal(res.body) };
    }
    const id = res.body?.destination_id;
    setBusy('Sending a test…');
    if (id) await runTest({ id });
    setBusy('');
    setPanel(null);
    return { ok: true };
  };

  const setThreshold = async (row, key) => {
    note(row.id, { kind: 'saving', text: 'Saving…' });
    const res = await post({ action: 'set_threshold', destination_id: row.id, severity_threshold: key });
    if (res.status !== 200) {
      note(row.id, { kind: 'bad', text: destinationRefusal(res.body) });
      return;
    }
    note(row.id, { kind: 'saved', text: savedNote(row.label, thresholdCopy(data?.rules, key)?.label ?? key) });
    setTimeout(() => setNotes((n) => (n[row.id]?.kind === 'saved' ? { ...n, [row.id]: null } : n)), SAVED_FOR_MS);
  };

  const setEnabled = async (row, on) => {
    const res = await post({ action: on ? 'enable' : 'disable', destination_id: row.id });
    note(row.id, res.status === 200 ? null : { kind: 'bad', text: destinationRefusal(res.body) });
  };

  const remove = async (row) => {
    setBusy('Removing…');
    const res = await post({ action: 'remove', destination_id: row.id });
    setBusy('');
    setRemoving(null);
    if (res.status !== 200) note(row.id, { kind: 'bad', text: destinationRefusal(res.body) });
    else if (place === row.id) setPlace('all');
  };

  const showOlder = async () => {
    const from = older.page?.from ?? data?.sent_page?.from;
    if (!from) return;
    setOlder((o) => ({ ...o, busy: true }));
    const res = await connectCall(`/connect/destinations?ws=${ws}&tz_offset=${tz}&before=${encodeURIComponent(from)}`);
    setOlder((o) => (res.status === 200
      ? { entries: [...o.entries, ...(res.body?.sent ?? [])], page: res.body?.sent_page ?? null, busy: false }
      : { ...o, busy: false }));
  };

  const showFormat = () => {
    setMessageOpen(true);
    messageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const seeWhatItGot = (row) => {
    setPlace(row.id);
    sentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const canChange = data?.can_change !== false;
  const rows = data?.destinations ?? [];
  const entries = [...(data?.sent ?? []), ...older.entries];
  const page = data?.sent_page
    ? { from: (older.page ?? data.sent_page).from, has_older: (older.page ?? data.sent_page).has_older, newest: entries[0]?.last_at }
    : null;
  const renderPanel = (kind) => (
    <AddPanel
      key={kind}
      kind={kind}
      ws={ws}
      wsName={wsName}
      data={data}
      busy={busy}
      onAdd={addPlace}
      onCancel={() => setPanel(null)}
    />
  );

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <DestinationsHeader wsName={wsName} data={phase.name === 'ready' ? data : null} lastTest={lastTest} />
      {phase.name === 'loading' && <DestinationsSkeleton />}
      {phase.name === 'error' && <CannotRead status={phase.status} wsName={wsName} onRetry={load} />}
      {phase.name === 'ready' && data && (
        <Stack spacing={2}>
          {rows.length === 0 ? (
            <AddPlaceCard
              capability={data.capability}
              open={panel}
              canChange={canChange}
              onOpen={setPanel}
              onShowFormat={showFormat}
              renderPanel={renderPanel}
            />
          ) : (
            <PlacesCard
              data={data}
              canChange={canChange}
              open={panel}
              onOpen={(kind) => setPanel(panel === kind ? null : kind)}
              renderPanel={renderPanel}
              rowProps={(row) => ({
                test: tests[row.id],
                note: notes[row.id],
                onThreshold: setThreshold,
                onEnabled: setEnabled,
                onTest: runTest,
                onSee: seeWhatItGot,
                onRemove: setRemoving,
              })}
            />
          )}
          {/* #7: the person's own "What to send where" — it extends the places above, never a second list. */}
          <NotifyPrefsCard ws={ws} data={data} onConnect={(kind) => setPanel(kind)} />
          {entries.length > 0 && (
            <SentCard
              ref={sentRef}
              entries={entries}
              page={page}
              places={rows}
              place={place}
              onPlace={setPlace}
              onOlder={showOlder}
              olderBusy={older.busy}
              ws={ws}
            />
          )}
          <MessageCard ref={messageRef} contract={data.contract} open={messageOpen} onToggle={() => setMessageOpen(!messageOpen)} />
        </Stack>
      )}
      <RemoveDialog row={removing} wsName={wsName} busy={busy === 'Removing…'} onCancel={() => setRemoving(null)} onRemove={remove} />
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

DestinationsGrid.propTypes = {
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
