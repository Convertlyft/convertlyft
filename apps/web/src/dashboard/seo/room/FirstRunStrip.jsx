import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import { SEO_FIRST_RUN as W } from '../../../../../../packages/db/src/owner-words';
import { useRoomRead } from './api';
import { firstRunLines, zeroReason } from './first-run';
import { StateCard } from './kit';

/** How often the strip reads again while the first run goes. */
const POLL_MS = 15_000;

/**
 * CVL-532: on a new site's first run every SEO screen says what is running, how far it has got and what comes next,
 * above the screen, so an empty screen is never unexplained. It reads the chain's own status and draws nothing once
 * the chain has finished, on a later run, or when a step stopped or waits for the owner (the Overview's cards).
 * The crawl's page count moves when /seo/audit is read (seo-audit-poll.mjs stores the crawler's counters then), so the
 * strip reads that too while the crawl runs. When the run ends, the room refreshes and the screens fill.
 */
export default function FirstRunStrip({ ws, onDone }) {
  const [poll, setPoll] = React.useState(0);
  const flow = useRoomRead('flow', ws, {}, poll);
  const lines = firstRunLines(flow.data);
  const running = Boolean(lines);
  const crawling = flow.data?.steps?.[0]?.status === 'running';
  React.useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (crawling) fetch(`/seo/audit?ws=${encodeURIComponent(ws)}`).catch(() => {});
      setPoll((n) => n + 1);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [ws, running, crawling]);
  const was = React.useRef(false);
  React.useEffect(() => {
    if (was.current && !running) onDone?.();
    was.current = running;
  }, [running, onDone]);
  if (!lines) return null;
  return <StateCard kind="waiting" title={lines.now} text={lines.next} />;
}

FirstRunStrip.propTypes = { ws: PropTypes.string.isRequired, onDone: PropTypes.func };

/**
 * CVL-532: Content briefs or Competitors with nothing to show after the chain has been through them: why, in owner
 * words, and the one next step. `children` (the screen's own empty state) otherwise.
 */
export function ZeroReason({ ws, tick = 0, screen, go, children = null }) {
  const flow = useRoomRead('flow', ws, {}, tick);
  const why = zeroReason(flow.data, screen);
  if (!why) return children;
  const action = why.action === 'connect'
    ? <Button variant="contained" href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>{W.connectSearchConsole}</Button>
    : <Button variant="outlined" onClick={() => go('keywords')}>{W.addSearches}</Button>;
  return <StateCard kind="nothing" title={why.text} action={action} />;
}

ZeroReason.propTypes = {
  children: PropTypes.node, go: PropTypes.func.isRequired, screen: PropTypes.oneOf(['briefs', 'competitors']).isRequired, tick: PropTypes.number, ws: PropTypes.string.isRequired,
};
