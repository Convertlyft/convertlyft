import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { RIGHT_LABELS } from '../../internals/team-logic';
import { longDate } from '../../internals/settingsPage';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import SetAsideRules from '../errors/SetAsideRules';
import { CantLoad, RowSkeleton, SettingsRow, SettingsSection } from './SettingsRow';

// SETTINGS → KEPT OUT OF YOUR NUMBERS (redesign, app audit 2026-09-30): the two
// Errors-room tools that do one job — your devices, and the errors you set aside
// — as two rows of one section instead of two cards of long captions.
//
// YOUR DEVICES (Errors room Task 5, docs/design/errors-room-2026-09-25.md §9.4, Q10). The owner's
// [removed when published: a note that named a real site or a private business detail]
// tag's requests — so their own testing counted as customer errors. A device marked here carries a
// token the tag sends with every event (apps/connect-server/lib/device-mark-routes.ts mints it;
// packages/tracker/src/device-mark.ts keeps it). The link is shown once, right after it is made: the
// list never carries it. "Mark this device as mine" is the main control and the name is optional:
// the server stores a blank name as "Unnamed device" (packages/db/src/device-marks.ts).
//
// THE BUTTONS FOLLOW THE VIEWER'S OWN SEAT: marking and removing need the Tasks right, so a seat
// without it is shown the list and a sentence, not buttons that cannot work.

function Devices({ ws, you, teamState, reload }) {
  const [version, setVersion] = React.useState(0);
  const url = `${CONNECT_BASE}/connect/errors/device-marks?ws=${ws}`;
  const { data, error } = useLiveJson(url, { reread: `${reload}-${version}` });
  const [label, setLabel] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState(null); // { link } | { error }

  const mayMark = you?.role === 'owner' || (you?.rights ?? []).includes('tasks');
  const marks = Array.isArray(data?.marks) ? data.marks : [];

  if (error && !data) return <CantLoad />;
  if (!data || teamState === 'loading') return <RowSkeleton lines={2} />;

  const mark = async (event) => {
    event.preventDefault();
    setBusy(true);
    const res = await connectCall('/connect/errors/device-marks', { method: 'POST', body: { ws, label } });
    setBusy(false);
    if (res.status === 200 && res.body?.link) {
      setNote({ link: res.body.link });
      setLabel('');
      setVersion((v) => v + 1);
      return;
    }
    // 409 (no site address) and 503 (not set up here) carry their own plain sentence.
    const said = (res.status === 409 || res.status === 503) && res.body?.error;
    setNote({ error: said || 'The device was not marked. Try again.' });
  };

  const remove = async (id) => {
    setLiveAnswer(url, (kept) => (kept ? { ...kept, marks: (kept.marks ?? []).filter((m) => m.id !== id) } : kept));
    const res = await connectCall(`/connect/errors/device-marks?ws=${ws}&id=${id}`, { method: 'DELETE' });
    if (res.status !== 200) setNote({ error: 'The device was not removed. Try again.' });
    setVersion((v) => v + 1);
  };

  return (
    <>
      {marks.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          None marked yet.
        </Typography>
      ) : (
        <Stack component="ul" spacing={1} sx={{ p: 0, m: 0, listStyle: 'none' }}>
          {marks.map((m) => (
            <Stack component="li" key={m.id} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  {m.label}
                </Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  Marked {longDate(m.createdAt)} · {m.lastSeenAt ? `Last seen ${longDate(m.lastSeenAt)}` : 'Not seen yet'}
                </Typography>
              </Box>
              {mayMark && (
                <Button size="small" color="error" onClick={() => remove(m.id)}>
                  Remove
                </Button>
              )}
            </Stack>
          ))}
        </Stack>
      )}
      {mayMark ? (
        <Stack component="form" onSubmit={mark} spacing={1.25} sx={{ mt: 1.25, alignItems: 'stretch' }}>
          <Button type="submit" variant="outlined" size="small" disabled={busy} sx={{ alignSelf: { xs: 'stretch', md: 'flex-start' }, minHeight: { xs: 44, md: 0 } }}>
            {busy ? 'Marking…' : 'Mark this device as mine'}
          </Button>
          <Box>
            <Typography component="label" htmlFor={`device-label-${ws}`} variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.5 }}>
              Name it (optional)
            </Typography>
            <TextField
              id={`device-label-${ws}`}
              name="device_label"
              placeholder="My phone"
              size="small"
              fullWidth
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </Box>
        </Stack>
      ) : you ? (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
          Only the owner, or someone the owner gave the {RIGHT_LABELS.tasks} right, can mark or remove a device.
        </Typography>
      ) : null}
      {note?.link && (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 0.5 }}>
            Open this link on the device, in the browser you use to look at your site. It marks that browser
            only. Anyone who opens it counts as you, so keep it to yourself.
          </Typography>
          <Link href={note.link} target="_blank" rel="noreferrer" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {note.link}
          </Link>
        </Box>
      )}
      {note?.error && (
        <Typography variant="caption" component="p" sx={{ color: 'error.main', mt: 1 }}>
          {note.error}
        </Typography>
      )}
    </>
  );
}

Devices.propTypes = { reload: PropTypes.number, teamState: PropTypes.string, ws: PropTypes.string, you: PropTypes.object };

export default function KeptOutSection({ ws, you, teamState, reload }) {
  return (
    <SettingsSection id="kept-out" title="Kept out of your numbers" caption="Your own visits, and errors you marked not a problem.">
      <SettingsRow
        id="settings-devices"
        label="Your devices"
        help="Visits from a device you mark are yours: they stay out of your numbers, and errors seen on them never become issues. A device you haven't marked counts as a visitor. We never use IP addresses to tell."
      >
        <Devices ws={ws} you={you} teamState={teamState} reload={reload} />
      </SettingsRow>
      <SettingsRow
        id="settings-set-aside"
        label="Errors that are not a problem"
        help="Errors you marked with “Everything like this is not a problem” on an error's page stay out of your count and your notifications. Removing a rule brings them back."
      >
        <SetAsideRules ws={ws} you={you} teamState={teamState} reload={reload} />
      </SettingsRow>
    </SettingsSection>
  );
}

KeptOutSection.propTypes = { reload: PropTypes.number, teamState: PropTypes.string, ws: PropTypes.string, you: PropTypes.object };
