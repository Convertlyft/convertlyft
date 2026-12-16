import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useRoomRead } from '../seo/room/api';
import { auditLineOf, siteAuditHref } from '../internals/first-audit';
import { SEO_FIRST_AUDIT as A } from '../../../../../packages/db/src/owner-words';

/** While this workspace's crawl runs, its line is read again this often (and only while the tab is in view), so it
 *  turns into its counts when the crawl ends. CVL-500 B review: no faster, the owner's rule on prod load (10-27). */
export const RUNNING_POLL_MS = 60_000;

/**
 * CVL-500 B — "First site audit: 9 issues, 4 for you to fix → Site audit" (or the running crawl, or a stopped one), on
 * Home, What to do, setup and the SEO Overview. It reads the slim GET /seo/audit-line (`lastCrawl` and Site audit's
 * counts), so it survives a reload; the Overview passes the room it already read as `room`. Nothing when there is
 * nothing to say. `fallback`: setup's note for the crawl it started, shown while no crawl is on file. `refusal`: the
 * reason the server refused setup's crawl, always shown (an older crawl's line does not hide it).
 */
export default function FirstAuditLine({ ws, place, room = undefined, tick = 0, fallback = null, note = null, refusal = null }) {
  const read = useRoomRead('audit-line', room === undefined ? ws : null, {}, tick);
  const line = auditLineOf(room === undefined ? read.data ?? null : room, place);
  const running = line?.kind === 'running' && room === undefined;
  const { refetch } = read;
  React.useEffect(() => {
    if (!running || !refetch) return undefined;
    // CVL-536: the same read again (one key, no new cache entry each minute), and once at once when the tab comes back
    // into view, so a crawl that ended while it was hidden shows its counts without waiting for the next minute.
    const again = () => { if (document.visibilityState === 'visible') void refetch(); };
    const t = setInterval(again, RUNNING_POLL_MS);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', again); };
  }, [running, refetch]);
  const refused = refusal ? <Alert severity="warning" data-first-audit="refusal" sx={{ mb: line ? 1 : 0 }}>{refusal}</Alert> : null;
  if (!line) return refused ?? (fallback ? <Alert severity="info" data-first-audit="fallback">{fallback}</Alert> : null);
  return (
    <>
      {refused}
      <Alert
        severity={line.kind === 'failed' ? 'warning' : 'info'}
        data-first-audit={line.kind}
        role="status"
        // In setup the audit opens in its own tab: the owner keeps their place in the steps (owner, 2026-11-12).
        action={<Button size="small" color="inherit" href={siteAuditHref(ws)} {...(place === 'setup' ? { target: '_blank', rel: 'noopener' } : {})} sx={{ minHeight: { xs: 44, sm: 36 }, whiteSpace: 'nowrap' }}>{A.open}</Button>}
        sx={{ alignItems: 'center', '& .MuiAlert-message': { minWidth: 0 } }}
      >
        {line.text}
        {note && line.kind === 'done' && line.issues > 0 ? <Typography variant="body2" component="span" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>{note}</Typography> : null}
      </Alert>
    </>
  );
}

FirstAuditLine.propTypes = {
  ws: PropTypes.string,
  place: PropTypes.oneOf(['home', 'todo', 'setup', 'overview']).isRequired,
  room: PropTypes.object,
  tick: PropTypes.number,
  fallback: PropTypes.node,
  note: PropTypes.node,
  refusal: PropTypes.node,
};
