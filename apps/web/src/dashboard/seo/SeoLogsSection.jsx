import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Collapse from '@mui/material/Collapse';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { LOG_UPLOAD_MAX_BYTES, uploadLine, uploadLog } from './log-upload';
import { coverageLine } from './logs-view';
import { useSeoJson } from './seoApi';
import { LogsReadout } from './SeoLogsReadout';

export { LogsReadout } from './SeoLogsReadout';

/**
 * PAGES › SERVER LOGS (S29; redesigned on the seo-pages mockup) — what Google
 * actually asks the site for.
 *
 * The owner uploads his access log; the service keeps counts of the requests
 * that claimed to be Google and nothing else, and checks each claim with
 * Google's own method. This screen shows those counts, and reads them against
 * the latest finished crawl for the two questions only a crawl can answer.
 *
 * EVERY NUMBER HERE IS A FIELD OF THE PAYLOAD (`seo-logs-view.mjs`), or a sum
 * of them (logs-view.js). Where the service could not answer — no crawl to
 * compare with, a crawl that did not reach the whole site — it sends a reason
 * instead of a number, and this screen prints the reason. A zero would say
 * "we looked and found nothing".
 */

/** The upload control and the one sentence that answers it. */
function LogUpload({ ws, onStored, onLine }) {
  const [busy, setBusy] = React.useState(false);
  const onFile = React.useCallback(async (event) => {
    const file = event.target.files?.[0];
    // Cleared at once so the same file can be chosen again.
    event.target.value = '';
    if (!file) return;
    if (file.size > LOG_UPLOAD_MAX_BYTES) {
      onLine({ ok: false, text: 'That file is larger than 4 MB. Compress it with gzip (a .gz file) or upload a shorter stretch of days. Nothing was sent.' });
      return;
    }
    setBusy(true);
    onLine(null);
    const answer = await uploadLog(ws, file);
    setBusy(false);
    const said = uploadLine(answer);
    onLine(said);
    if (said.ok) onStored?.();
  }, [ws, onStored, onLine]);

  return (
    <Button component="label" variant="outlined" disabled={busy} sx={{ flexShrink: 0, alignSelf: { xs: 'stretch', sm: 'auto' } }}>
      {busy ? 'Reading the log…' : 'Upload a log'}
      <input type="file" hidden accept=".log,.txt,.gz,text/plain,application/gzip" onChange={onFile} />
    </Button>
  );
}
LogUpload.propTypes = { ws: PropTypes.string.isRequired, onStored: PropTypes.func, onLine: PropTypes.func.isRequired };

/** The card on top: what this is, whose logs and which days, what is kept. */
function LogsHeader({ ws, view, onStored }) {
  const [line, setLine] = React.useState(null);
  const [rules, setRules] = React.useState(false);
  const covered = coverageLine(view);
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}>
          <Typography variant="h6" component="h2" sx={{ flexGrow: 1 }}>What Google asked your site for</Typography>
          <LogUpload ws={ws} onStored={onStored} onLine={setLine} />
        </Stack>
        {covered ? <Typography variant="body2" sx={{ mt: 1 }}>{covered}</Typography> : null}
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
          We keep counts per day, address and answer, and nothing else: no line of the file and no visitor’s address.
        </Typography>
        <Button
          size="small"
          sx={{ mt: 0.5, ml: -1 }}
          aria-expanded={rules}
          aria-controls="logs-which-files"
          onClick={() => setRules((r) => !r)}
        >
          Which files work
        </Button>
        <Collapse in={rules}>
          <Typography id="logs-which-files" variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Upload your server’s access log (.log, .txt or .gz, up to 4 MB; Apache, nginx or IIS). We keep
            counts of the requests that claimed to be Google, per day, page and status, and nothing else: no
            line of the file, no visitor’s address, no copy of the file. A file uploaded again replaces
            what it held before, and rotated files can go up one after another, in any order. A file that
            overlaps only part of an earlier upload of a day leaves that day as it was, and says so, so
            upload the logs of several servers for the same days as one file.
          </Typography>
        </Collapse>
        {line ? (
          <Typography role="status" variant="body2" sx={{ mt: 1, color: line.ok ? 'text.secondary' : SEVERITIES.warn.ink }}>
            {line.text}
          </Typography>
        ) : null}
      </CardContent>
    </Card>
  );
}
LogsHeader.propTypes = { ws: PropTypes.string.isRequired, view: PropTypes.object, onStored: PropTypes.func };

/** What loads, in the shape it loads in: no zeros, no "Loading…" in the figures. */
function LogsLoading() {
  return (
    <Card variant="outlined" aria-busy="true">
      <CardContent>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>Reading the uploaded logs…</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: 2, mt: 1.5 }}>
          {[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={72} />)}
        </Box>
        <Stack spacing={1} sx={{ mt: 2 }}>
          {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} variant="rounded" height={28} />)}
        </Stack>
      </CardContent>
    </Card>
  );
}

export default function SeoLogsSection({ ws, tick, refresh, crawl = null }) {
  const { data, error } = useSeoJson('logs', ws, tick);
  return (
    <Stack spacing={2}>
      <LogsHeader ws={ws} view={data} onStored={refresh} />
      {error ? (
        <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>
          Could not read the stored counts just now. Nothing about them changed.
        </Typography>
      ) : data ? (
        <LogsReadout view={data} ws={ws} crawl={crawl} />
      ) : (
        <LogsLoading />
      )}
    </Stack>
  );
}
SeoLogsSection.propTypes = {
  ws: PropTypes.string.isRequired,
  tick: PropTypes.number.isRequired,
  refresh: PropTypes.func,
  /** The room's own navigation, when the parent passes it; a plain link otherwise. */
  crawl: PropTypes.object,
};
