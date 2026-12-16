import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import { visibleInterval } from '../internals/visible-interval';
import { siteCaption } from './labels';
import { fmtTime } from './room/format.js';
import SeoSpeedTable from './SeoSpeedTable';
import { ActionButton, nextStepOf, showRefusal } from './room/action';
import { basisLine, batchLine, failedReasonText, pagePath, pagesLeftToday, queueLine, queueSpeed, readSpeed } from './speed-view';

/**
 * SITE AUDIT › SPEED (SEO wave 4, unit E; benchmark gap 8) — open-seo's
 * site-wide Performance tab, on our terms.
 *
 * OPENING THIS SCREEN ASKS GOOGLE NOTHING. It reads what is stored
 * (GET /seo/speed). Tests run only when the owner presses "Test the top N
 * pages": the press queues them and answers at once, and the `seo-speed` cron
 * runs them in the background, a few every five minutes, inside R3's hourly
 * cap. While a batch runs, this screen reads the table again once a minute —
 * a read, still free. Google's speed test costs nothing, so there is no price
 * to confirm; there is a daily page limit, and the screen says how much is left.
 */

const POLL_MS = 60_000;

function Header({ data, onQueued }) {
  const cap = data.cap ?? {};
  const choices = Array.isArray(cap.choices) && cap.choices.length ? cap.choices : [10];
  const [top, setTop] = React.useState(choices[0]);
  const [line, setLine] = React.useState(null);
  const left = pagesLeftToday(cap);
  const running = data.batch?.status === 'queued';
  const disabled = running || !data.crawl || left === 0;

  // CVL-482 3.6 (owner Q8): a Short press — "Queueing…", then a tick and the line saying what was queued; a refusal
  // (no crawl, a batch running, today's limit) is the banner's real reason.
  const press = async () => {
    setLine(null);
    const answer = await queueSpeed(data.ws, top);
    const said = queueLine(answer.status, answer.body);
    if (said.severity !== 'success') {
      showRefusal({ what: 'the speed test', reason: said.text, next: nextStepOf({ status: answer.status, body: answer.body }) });
      return false;
    }
    setLine(said);
    onQueued();
    return true;
  };

  const failed = data.batch?.failed ?? [];
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1" component="h2">Speed</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          Google’s speed test on each page, on a phone and on a computer, with Chrome’s real-visitor data beside it where
          Chrome has any. Opening this page tests nothing; it shows the latest result for each page.
        </Typography>
        <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 2 }}>
          <TextField size="small" select label="Pages" value={top} onChange={(e) => setTop(Number(e.target.value))} sx={{ minWidth: 96 }}>
            {choices.map((n) => <MenuItem key={n} value={n}>{n}</MenuItem>)}
          </TextField>
          <ActionButton kind="short" variant="contained" label={`Test the top ${top} pages`} busyLabel="Queueing…" doneLabel="Queued" run={press} disabled={disabled} />
        </Stack>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
          {data.crawl
            ? `Pages from the crawl finished ${siteCaption(data.crawl.finishedAt)}, each tested on a phone and a computer. `
            : 'There is no finished crawl yet, so there are no pages to test. Crawl the site first. '}
          {`Free: Google does not charge for its speed test. Up to ${cap.pagesPerDay ?? 0} pages a day; ${left} left, and the count starts again at ${resetsAt()}.`}
        </Typography>
        {data.batch ? (
          <Box sx={{ mt: 1.5 }} aria-live="polite">
            <Typography variant="body2">{batchLine(data.batch)}</Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{basisLine(data.batch.basis)}</Typography>
            {failed.length ? (
              <Stack component="ul" spacing={0.25} sx={{ listStyle: 'none', p: 0, m: 0, mt: 0.5 }}>
                {failed.slice(0, 5).map((f) => (
                  <Typography component="li" variant="caption" key={`${f.url}|${f.strategy}`} sx={{ color: 'text.secondary' }}>
                    {`${pagePath(f.url)} on a ${f.strategy === 'mobile' ? 'phone' : 'computer'}: ${failedReasonText(f.reason)}. Nothing about the page was concluded from that.`}
                  </Typography>
                ))}
                {failed.length > 5 ? <Typography component="li" variant="caption" sx={{ color: 'text.secondary' }}>{`And ${failed.length - 5} more.`}</Typography> : null}
              </Stack>
            ) : null}
          </Box>
        ) : null}
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}
Header.propTypes = { data: PropTypes.object.isRequired, onQueued: PropTypes.func.isRequired };

// CVL-388 S2-1: the daily count runs on UTC days (seo-speed.mjs); said as the site's clock.
const resetsAt = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return fmtTime(d.toISOString()); };

export default function SeoSpeed({ ws }) {
  const [read, setRead] = React.useState({ state: 'loading' });
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    readSpeed(ws).then((next) => { if (live) setRead(next); });
    return () => { live = false; };
  }, [ws, tick]);
  const running = read.state === 'ready' && read.data.batch?.status === 'queued';
  React.useEffect(() => {
    if (!running) return undefined;
    // C2: no polls from a hidden tab; one read when it is shown again.
    return visibleInterval(() => setTick((n) => n + 1), POLL_MS);
  }, [running]);

  if (read.state === 'loading') return <LiveState error={false} loading what="the speed table" shape="section" />;
  if (read.state !== 'ready') {
    return (
      <Card variant="outlined">
        <CardContent>
          <Typography variant="body2">
            {read.state === 'refused' ? 'Your seat in this workspace cannot read its speed table.'
              : read.state === 'not-migrated' ? read.reason
                : 'The speed table could not be read just now. Nothing was tested or changed.'}
          </Typography>
        </CardContent>
      </Card>
    );
  }
  const data = { ...read.data, ws };
  return (
    <Stack spacing={2}>
      <Header data={data} onQueued={() => setTick((n) => n + 1)} />
      <Card variant="outlined">
        <CardContent>
          {data.results.length ? <SeoSpeedTable results={data.results} /> : (
            <EmptyState>
              No page has been tested yet. Press “Test the top pages” above, or open a page on the Pages tab and run
              Google’s speed test on it there.
            </EmptyState>
          )}
        </CardContent>
      </Card>
    </Stack>
  );
}

SeoSpeed.propTypes = {
  /** The workspace whose site is shown. */
  ws: PropTypes.string.isRequired,
};
