import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import { ActionButton, showRefusal } from './room/action';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { LiveState } from '../internals/useLiveJson';
import { siteCaption } from './labels';
import {
  CONTEXT_FIELDS, CONTEXT_MAX, contextFailureLine, contextReaders, readContext, saveContext,
} from './site-context';

/**
 * CONTEXT (SEO wave 3, unit D) — what the owner writes about the site, for
 * the drafts to read: open-seo's Context screen, without the parts only an
 * agent writes there (key pages, custom sections, a research log), because no
 * agent writes here.
 *
 * EVERY FIELD IS THE OWNER'S. Nothing is filled in, suggested or pulled from
 * another screen; an empty field says "Empty". And the screen says who reads
 * it — the drafts and an agent over MCP do; the assistant does not yet — so nobody
 * writes here believing every agent will see it. All of it: site-context.js.
 */

/** Who reads the context, one line each. */
export function ContextReaders() {
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1" component="h2">Who reads this</Typography>
        <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}>
          {contextReaders().map((r) => (
            <Box component="li" key={r.who}>
              <Typography variant="body2"><strong>{r.who}.</strong> {r.line}</Typography>
            </Box>
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
}

/** The fields, for one state of the read. */
export function ContextForm({ context, updatedAt, onChange, onSave, busy = false, line = null }) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1" component="h2">Context</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          What the site is, who it serves, where it sells and who it competes with, in your words. Write what you know;
          leave the rest empty.
          {updatedAt ? ` Last saved ${siteCaption(updatedAt)}.` : ' Nothing saved yet.'}
        </Typography>
        <Stack spacing={2} sx={{ mt: 2 }}>
          {CONTEXT_FIELDS.map((f) => (
            <TextField
              key={f.key}
              label={f.label}
              helperText={`${f.help}${context[f.key].trim() === '' ? ' Empty.' : ''}`}
              value={context[f.key]}
              onChange={(event) => onChange({ ...context, [f.key]: event.target.value })}
              disabled={busy}
              multiline
              minRows={f.key === 'rivals' ? 3 : 2}
              fullWidth
              slotProps={{ htmlInput: { maxLength: CONTEXT_MAX } }}
            />
          ))}
        </Stack>
        {/* CVL-482 3.6 (owner Q8): Short — Saving…, then a tick; a refusal is the room's banner. */}
        <ActionButton kind="short" variant="contained" size="medium" label="Save context" sx={{ mt: 2 }} disabled={busy} run={() => onSave()} />
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}

ContextForm.propTypes = {
  context: PropTypes.object.isRequired,
  updatedAt: PropTypes.string,
  onChange: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  busy: PropTypes.bool,
  line: PropTypes.object,
};

export default function SeoContext({ ws }) {
  const [read, setRead] = React.useState({ state: 'loading' });
  const [draft, setDraft] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    setRead({ state: 'loading' });
    readContext(ws).then((next) => {
      if (!live) return;
      setRead(next);
      if (next.state === 'ready') setDraft(next.context);
    });
    return () => {
      live = false;
    };
  }, [ws]);

  if (read.state === 'loading') return <LiveState error={false} loading what="this site’s context" shape="section" />;
  if (read.state !== 'ready' || !draft) {
    return (
      <Card variant="outlined">
        <CardContent>
          <Typography variant="body2">
            {read.state === 'refused'
              ? 'Your seat in this workspace cannot read its context.'
              : 'This site’s context could not be read just now. Nothing was changed.'}
          </Typography>
        </CardContent>
      </Card>
    );
  }
  const save = async () => {
    setBusy(true);
    setLine(null);
    const { status, body } = await saveContext(ws, draft);
    setBusy(false);
    if (status !== 200) {
      showRefusal({ what: 'the context', reason: contextFailureLine(status, body) });
      return false;
    }
    setDraft(body.context);
    setRead({ state: 'ready', context: body.context, updatedAt: body.updatedAt });
    setLine({ severity: 'success', text: 'Saved. The next draft you ask for reads it.' });
    return true;
  };
  return (
    <Stack spacing={2}>
      <ContextForm context={draft} updatedAt={read.updatedAt} onChange={setDraft} onSave={save} busy={busy} line={line} />
      <ContextReaders />
    </Stack>
  );
}

SeoContext.propTypes = { ws: PropTypes.string.isRequired };
