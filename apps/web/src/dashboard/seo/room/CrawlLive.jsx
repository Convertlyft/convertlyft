import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../../internals/severity';
import { EMPTY_CRAWL, applyFrame, crawlPercent, parseSse, queueLine, shouldReconnect, soFarProblems } from './crawl-stream';
import { RoomTable } from './kit';
import { roomAction } from './api';
import { countOf, fmtNum, pathOf } from './format';
import { visibleInterval } from '../../internals/visible-interval';
import { isRecheck, runningLabel } from '../run-kind';
import { ActionButton, WaitingCard, nextStepOf, showRefusal } from './action';
import { startCrawlJob } from './longJobs';

/** How many pages the live table shows; the finished audit lists them all. */
const LIVE_ROWS = 25;
const RECONNECT_MS = 2_000;
/** While a crawl runs, re-read the room this often in case the stream is unavailable. */
const POLL_MS = 20_000;

/**
 * ONE CRAWL AT A TIME, VISIBLY (walkthrough 2026-10-08). The button greys out
 * and reads "Crawling…" from the press until the crawl ends; the server refuses
 * a second crawl as well (seo-actions-audit `run-audit`), so a second tab or
 * the schedule cannot double-crawl either. `latest` is the audit read's newest
 * run: status 'posted' means the crawler is still on it.
 * CVL-482 3.6 (owner Q8): Run crawl now is a LONG action. Pressed, it says "Starting…"; started, the screen shows the
 * crawl's waiting card in place (CrawlWaiting) and the menu watches it (longJobs), so the owner can leave. A refusal
 * is the banner's real reason and one next step, never a toast. The old toast promised "keywords and competitors
 * follow by themselves", which a crawl that finished while the chain ran did not keep (inventory, 10-17).
 */
export function useCrawl({ ws, latest, maxPages, refresh }) {
  const [pressed, setPressed] = React.useState(false);
  const running = latest?.status === 'posted';
  // A new audit read ends the press; from then on the run's own status greys the
  // button. Not the press's reply: a refused second tab (409) would light up again
  // [removed when published: a note that named a real site or a private business detail]
  React.useEffect(() => { setPressed(false); }, [latest]);
  const refreshRef = React.useRef(refresh);
  refreshRef.current = refresh;
  React.useEffect(() => {
    if (!running) return undefined;
    return visibleInterval(() => refreshRef.current?.(), POLL_MS); // C2: paused while hidden
  }, [running]);
  /** Resolves true when the crawl started (the waiting card follows), false when it was refused (the banner says why;
   *  `onRefused` hears the same reason, for a page that draws no banner, such as AI at work). */
  const start = async ({ onRefused } = {}) => {
    const r = await roomAction('run-audit', ws, maxPages ? { max_crawl_pages: maxPages } : {});
    // Grey from the answer until the next audit read, refused or not (a second tab's 409 must not light up again).
    // Set after the request, so the press itself commits only the button's own "Starting…" (inside 100 ms).
    setPressed(true);
    const started = r.ok && r.body?.status === 'started';
    if (started) {
      startCrawlJob(ws, r.body?.runId ?? null);
    } else {
      const reason = r.body?.reason ?? r.reason ?? 'The crawl did not start.';
      if (onRefused) onRefused(reason, nextStepOf(r));
      else showRefusal({ reason, next: nextStepOf(r) });
    }
    refresh?.();
    return started;
  };
  // CVL-388: a list re-check running says so (run-kind.js), never "Crawling…".
  return { busy: pressed || running, running, recheck: running && isRecheck(latest), busyLabel: running && isRecheck(latest) ? runningLabel(latest) : 'Crawling…', start };
}

export function CrawlButton({ crawl, label = 'Run crawl now', ...props }) {
  return <ActionButton kind="long" {...props} run={crawl.start} disabled={crawl.busy} label={crawl.busy ? crawl.busyLabel ?? 'Crawling…' : label} />;
}
CrawlButton.propTypes = { crawl: PropTypes.object.isRequired, label: PropTypes.string };

/** The site's usual crawl time, from its own finished crawls of the whole site (not list re-checks): the middle one,
 *  in whole minutes. Null with none on file — no time is said then, never a guess. */
export function usualCrawlMinutes(runs) {
  const took = (Array.isArray(runs) ? runs : [])
    .filter((r) => r?.status === 'done' && r.source !== 'list' && r.startedAt && r.finishedAt)
    .map((r) => Date.parse(r.finishedAt) - Date.parse(r.startedAt))
    .filter((ms) => Number.isFinite(ms) && ms > 0)
    .sort((a, b) => a - b);
  if (!took.length) return null;
  return Math.max(1, Math.round(took[Math.floor((took.length - 1) / 2)] / 60_000));
}

/** CVL-482 3.6: the crawl's waiting card, in place on Site audit while a crawl of the whole site runs. */
export function CrawlWaiting({ runs = null, saving = false }) {
  const steps = [
    { key: 'start', label: 'Crawler started', state: 'done' },
    { key: 'read', label: 'Reading and checking each page', state: saving ? 'done' : 'now' },
    { key: 'save', label: 'Saving the results', state: saving ? 'now' : 'todo' },
  ];
  return <WaitingCard title="Crawling your site" steps={steps} usualMinutes={usualCrawlMinutes(runs)} />;
}
CrawlWaiting.propTypes = { runs: PropTypes.array, saving: PropTypes.bool };

function statusPill(code) {
  if (code == null) return '—';
  const sev = code >= 400 ? SEVERITIES.broken : code >= 300 ? SEVERITIES.warn : null;
  return <Chip size="small" label={code} sx={{ height: 20, fontSize: 12, ...(sev ? tinted(sev.color) : {}) }} />;
}

/**
 * THE CRAWL, WATCHED. Reads `/seo/crawl/stream` (the crawler's own events,
 * proxied under this workspace): the bar moves on the crawler's counters and
 * each page lands as it is opened. A dropped stream reconnects; the crawler
 * replays from the start and pages are keyed by address, so nothing doubles.
 * `onDone` fires once when the crawl itself ends. `compact` is the Dashboard's
 * one-line form with a link to the full view.
 */
/**
 * CVL-461 S15 (seo_so_far_card) — "SO FAR": the named problems the crawl has found on the pages read so far, before the
 * audit is saved. Each from the crawler's own page frames (its catalogue title and severity), worst first.
 */
export function SoFar({ state }) {
  const { top, more } = soFarProblems(state);
  return (
    <Box data-evidence="crawl-so-far">
      <Typography variant="subtitle2" component="h3">So far</Typography>
      {top.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {state.pages.length === 0 ? 'Problems show here as the first pages are read.' : `No problem on the ${countOf(state.pages.length, 'page')} read so far.`}
        </Typography>
      ) : (
        <Stack component="ul" spacing={0.25} sx={{ m: 0, pl: 2.5 }}>
          {top.map((p) => (
            <Typography key={p.id} component="li" variant="body2">
              <Box component="span" sx={{ fontWeight: p.severity === 'critical' ? 600 : 400 }}>{p.title}</Box>
              {` — ${countOf(p.pages, 'page')}`}
            </Typography>
          ))}
          {more > 0 ? <Typography component="li" variant="body2" sx={{ color: 'text.secondary', listStyle: 'none' }}>{`and ${countOf(more, 'more problem')}; the full list is in the audit when it is saved.`}</Typography> : null}
        </Stack>
      )}
    </Box>
  );
}
SoFar.propTypes = { state: PropTypes.object.isRequired };

export default function CrawlLive({ ws, runId, onDone, compact = false, onOpen, soFar = false }) {
  const [state, setState] = React.useState(EMPTY_CRAWL);
  const [wire, setWire] = React.useState('connecting');
  const doneRef = React.useRef(false);
  const onDoneRef = React.useRef(onDone);
  onDoneRef.current = onDone;

  React.useEffect(() => {
    if (!ws || !runId) return undefined;
    let cancelled = false;
    let controller = null;
    let timer = null;
    const connect = async () => {
      controller = new AbortController();
      setWire('connecting');
      let res;
      try {
        res = await fetch(`/seo/crawl/stream?ws=${encodeURIComponent(ws)}&runId=${encodeURIComponent(runId)}`, { headers: { accept: 'text/event-stream' }, signal: controller.signal });
      } catch {
        if (!cancelled) timer = setTimeout(connect, RECONNECT_MS);
        return;
      }
      if (!res.ok || !res.body) { setWire(res.status === 404 ? 'gone' : 'error'); return; }
      setWire('live');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let latest = EMPTY_CRAWL;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { frames, rest } = parseSse(buffer);
          buffer = rest;
          if (frames.length === 0) continue;
          latest = frames.reduce(applyFrame, latest);
          setState(latest);
        }
      } catch {
        // aborted — by us on unmount, or the socket dropped
      }
      if (cancelled) return;
      if (shouldReconnect(latest)) { setWire('reconnecting'); timer = setTimeout(connect, RECONNECT_MS); return; }
      setWire('ended');
      if (!doneRef.current) { doneRef.current = true; onDoneRef.current?.(latest); }
    };
    connect();
    return () => { cancelled = true; if (timer) clearTimeout(timer); controller?.abort(); };
  }, [ws, runId]);

  const percent = crawlPercent(state);
  // CVL-461 S16: while it waits for a crawler slot, the line counts the wait (a tick a second, only then).
  const [, tick] = React.useState(0);
  const waiting = state.queue?.state === 'waiting' && state.crawled == null;
  React.useEffect(() => { if (!waiting) return undefined; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [waiting]);
  const counters = queueLine(state) ?? (state.crawled == null
    ? (wire === 'error' || wire === 'gone' ? 'The live view is not available; this page re-reads the crawl every 20 seconds.' : 'Waiting for the first page to land.')
    : `${countOf(state.crawled, 'page')} crawled${state.queued != null ? `, ${fmtNum(state.queued)} queued` : ''}${state.maxPages ? ` — of up to ${fmtNum(state.maxPages)}` : ''}`);
  const wireLabel = { live: 'live', reconnecting: 'reconnecting', ended: 'ended', gone: 'run not found', error: 'live view unavailable' }[wire] ?? 'connecting';

  return (
    <Card variant="outlined" sx={{ p: 1.5, mb: 2 }} aria-label="Crawl in progress" aria-live="polite">
      <Stack spacing={1}>
        <Stack sx={{ alignItems: 'center' }} direction="row" spacing={1}>
          <Typography sx={{ fontWeight: 600, flexGrow: 1 }}>
            {state.done ? 'The crawl has finished — saving the results' : 'The crawl is running'}{state.startUrl ? ` — ${state.startUrl}` : ''}
          </Typography>
          <Chip size="small" variant="outlined" label={wireLabel} color={wire === 'live' ? 'success' : 'default'} />
          {compact && onOpen ? <Link component="button" type="button" onClick={onOpen}>Watch it →</Link> : null}
        </Stack>
        <LinearProgress variant={percent == null ? 'indeterminate' : 'determinate'} value={percent ?? 0} sx={{ height: 6, borderRadius: 1 }} />
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{counters}</Typography>
        {state.restarts > 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Restarted after an update — the crawler began this audit again from the start, so the pages below are from the new attempt.
          </Typography>
        ) : null}
        {soFar && !compact ? <SoFar state={state} /> : null}
        {!compact && state.pages.length > 0 ? (
          <Box>
            <RoomTable
              caption="Pages as they land" rowKey="url" rows={state.pages.slice(-LIVE_ROWS).reverse()}
              columns={[
                { key: 'url', label: 'Page', width: '38%', title: (p) => p.url, render: (p) => pathOf(p.url) },
                { key: 'status', label: 'Status', width: 80, render: (p) => statusPill(p.status) },
                { key: 'title', label: 'Title', render: (p) => p.title ?? (p.bodyAudited ? 'no title' : 'not a document') },
                { key: 'issues', label: 'Issues', align: 'right', width: 90, render: (p) => p.issueIds.length || '—' },
                { key: 'ms', label: 'ms', align: 'right', width: 70, render: (p) => p.ms ?? '—' },
              ]}
            />
            {state.pages.length > LIVE_ROWS ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>Showing the newest {LIVE_ROWS} of {fmtNum(state.pages.length)} pages; the finished audit lists them all.</Typography> : null}
          </Box>
        ) : null}
      </Stack>
    </Card>
  );
}
CrawlLive.propTypes = { ws: PropTypes.string.isRequired, runId: PropTypes.string.isRequired, onDone: PropTypes.func, compact: PropTypes.bool, onOpen: PropTypes.func, soFar: PropTypes.bool };
