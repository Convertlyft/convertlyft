import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { WHAT_COUNTS } from '../../../../../../packages/db/src/owner-words';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import { afterSave, choiceName, countingUrl, ruleName, saveResults, withResult } from '../../internals/what-counts';
import { openWhatCounts } from '../../internals/whatCountsOpen';
import { CantLoad, RowSkeleton } from './SettingsRow';

// SETTINGS → THIS SITE → WHAT COUNTS AS A RESULT (owner ruling Q-S10, 15 Nov): every key that counts as the site's
// result now, each with Remove (forward-only: it stops counting from the moment it is removed), and the panel's opener.
// The read is the panel's own (one request); the write and who may make it are the server's (internals/what-counts.js).
export default function WhatCountsSetting({ ws }) {
  const url = countingUrl(ws);
  const { data, error } = useLiveJson(url);
  const [busy, setBusy] = React.useState(null);
  const [note, setNote] = React.useState(null); // { ok, text }
  React.useEffect(() => setNote(null), [ws]);
  if ((error && !data) || (data && !Array.isArray(data.counting))) return <CantLoad>{WHAT_COUNTS.cantLoad}</CantLoad>;
  if (!data) return <RowSkeleton lines={2} />;
  const mayEdit = data.may_edit === true;
  // CVL-1042: keys that count only by a rule our team set (a page view on one page): listed with where, no Remove.
  const rules = Array.isArray(data.countingRules) ? data.countingRules : [];
  const remove = async (key) => {
    setBusy(key);
    setNote(null);
    const result = await saveResults(ws, { stop: key });
    setBusy(null);
    if (!result.ok) {
      setNote({ ok: false, text: result.message });
      return;
    }
    setLiveAnswer(url, (kept) => afterSave(kept, result.counting));
    setNote({ ok: true, text: WHAT_COUNTS.removed });
  };
  return (
    <>
      {data.counting.length === 0 && rules.length === 0 ? (
        <Typography variant="body2">{withResult(WHAT_COUNTS.nothingYet, data.siteType)}</Typography>
      ) : (
        <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {data.counting.map((key) => (
            <Stack component="li" key={key} direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{choiceName(key)}</Typography>
              {mayEdit ? (
                <Button
                  size="small"
                  variant="text"
                  color="inherit"
                  disabled={busy !== null}
                  onClick={() => remove(key)}
                  aria-label={WHAT_COUNTS.removeLabel.replace('{name}', choiceName(key))}
                  sx={{ flex: 'none', minHeight: { xs: 44, md: 30 } }}
                >
                  {WHAT_COUNTS.remove}
                </Button>
              ) : null}
            </Stack>
          ))}
          {rules.map((r) => (
            <Stack component="li" key={`${r.key} ${JSON.stringify(r.rule)}`} spacing={0.25}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{ruleName(r)}</Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>{WHAT_COUNTS.setByTeam}</Typography>
            </Stack>
          ))}
        </Stack>
      )}
      <Button size="small" variant="outlined" onClick={openWhatCounts} sx={{ mt: 1, minHeight: { xs: 44, md: 32 } }}>
        {WHAT_COUNTS.open}
      </Button>
      {note ? (
        <Typography variant="caption" component="p" role="status" sx={{ mt: 0.75, color: note.ok ? 'text.secondary' : 'error.main' }}>{note.text}</Typography>
      ) : !mayEdit ? (
        <Typography variant="caption" component="p" sx={{ mt: 0.75, color: 'text.secondary' }}>{WHAT_COUNTS.readOnly}</Typography>
      ) : null}
    </>
  );
}

WhatCountsSetting.propTypes = { ws: PropTypes.string };
