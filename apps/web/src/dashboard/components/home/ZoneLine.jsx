import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { saveReportZone, savedLine } from '../../internals/reportZoneSetting';
import { NOT_NOW, suggestZone, useZone, zoneLine } from '../../internals/zoneSuggest';

const hiddenKey = (ws) => `cvl-zone-line-hidden:${ws}`;
const hidden = (ws) => {
  try {
    return localStorage.getItem(hiddenKey(ws)) === '1';
  } catch {
    return false;
  }
};

/**
 * CVL-921 S9: one line on Home offering the clock most of the site's people are on (internals/zoneSuggest.js).
 * The owner or an admin only (the zone is theirs to change, K3); the save is Settings' own (saveReportZone).
 */
export default function ZoneLine({ ws, view, current, browser = null, mayChange = false }) {
  const [gone, setGone] = React.useState(() => hidden(ws));
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null); // { ok, text }
  const s = mayChange ? suggestZone({ countries: view?.countries, sightings: view?.countrySightings, current, browser }) : null;
  if (gone || (!s && !note?.ok)) return null;
  if (note?.ok) {
    return (
      <Typography variant="body2" role="status" sx={{ color: 'text.secondary' }}>
        {note.text}
      </Typography>
    );
  }
  const use = async () => {
    setSaving(true);
    const r = await saveReportZone(ws, s.zone);
    setSaving(false);
    setNote(r.ok ? { ok: true, text: savedLine(r.zone) } : { ok: false, text: r.message });
  };
  const notNow = () => {
    try {
      localStorage.setItem(hiddenKey(ws), '1');
    } catch {
      /* this visit only */
    }
    setGone(true);
  };
  return (
    <Typography variant="body2" component="div" sx={{ color: 'text.secondary' }}>
      {zoneLine(s, current)}{' '}
      <Button size="small" variant="outlined" disabled={saving} onClick={use} sx={{ ml: 0.5, minHeight: { xs: 44, md: 32 } }}>
        {useZone(s.zone)}
      </Button>{' '}
      <Button size="small" variant="text" color="inherit" onClick={notNow} sx={{ minHeight: { xs: 44, md: 32 } }}>
        {NOT_NOW}
      </Button>
      {note ? (
        <Typography variant="caption" component="p" role="status" sx={{ mt: 0.5, color: 'error.main' }}>
          {note.text}
        </Typography>
      ) : null}
    </Typography>
  );
}

ZoneLine.propTypes = {
  browser: PropTypes.string,
  current: PropTypes.string,
  mayChange: PropTypes.bool,
  view: PropTypes.object,
  ws: PropTypes.string.isRequired,
};
