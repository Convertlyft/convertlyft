import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Pill, RoomSkeleton, StateCard } from '../../kit';
import { fmtDate, fmtNum } from '../../format';
import { roomAction, sayRefusal, useRoomRead } from '../../api';
import { ActionButton } from '../../action';
import { issueTitle } from '../../../copy-table';
import CrawlPrice, { DEFAULT_CRAWL_PAGES } from '../../CrawlPrice';
import { IssueList } from '../SiteAudit';

/**
 * CVL-461 S52 — a full site audit of a competitor, on the owner's press (seo_competitor_audit; the read carries
 * `competitorAudits` only while it is on). The crawl is the crawl API's (seo-competitor-audit.mjs): its pages come off
 * the plan's pages like a crawl of the site itself, and its findings never reach the site's to-dos, score or alerts.
 */
const MAX = 500;
const bare = (d) => String(d ?? '').toLowerCase().replace(/^www\./, '');

/** The row's control: start an audit, or open the newest one of this domain. */
export function AuditCell({ ws, row, audits, room, onOpen }) {
  const [asking, setAsking] = React.useState(false);
  const [pages, setPages] = React.useState(String(room?.context?.crawlMaxPages ?? DEFAULT_CRAWL_PAGES));
  const last = audits?.[bare(row.domain)] ?? null;
  const n = Math.min(Math.max(1, Math.trunc(Number(pages) || 0)), MAX);
  // CVL-482 3.6 (owner Q8): Long — "Starting…" on the press, then the audit opens on its live card; a refusal closes the
  // dialog and the room's banner says the real reason and one next step. What it uses (pages) shows before the press.
  const start = async () => {
    const r = await roomAction('competitor-audit', ws, { domain: row.domain, max_pages: n });
    setAsking(false);
    if (r.ok && r.body?.crawlId) { onOpen(r.body.crawlId); return true; }
    return sayRefusal(`audit ${row.domain}`, { ...r, reason: r.reason ?? r.body?.reason ?? 'The audit did not start.' });
  };
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
      {last ? <Button size="small" onClick={() => onOpen(last.crawlId)}>{last.status === 'running' ? 'Audit running' : 'Open audit'}</Button> : null}
      <Button size="small" onClick={() => setAsking(true)}>{last ? 'Audit again' : 'Full site audit'}</Button>
      <Dialog open={asking} onClose={() => setAsking(false)} fullWidth maxWidth="xs">
        <DialogTitle>Full site audit of {row.domain}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            Reads up to {fmtNum(n)} pages of {row.domain}, obeying its robots.txt. They come out of your plan&apos;s pages, the same as a crawl of your own site. The result is shown here, labelled {row.domain}; it never goes into your to-dos, score or alerts.
          </Typography>
          <TextField label={`Pages to read (1–${MAX})`} type="number" size="small" fullWidth value={pages}
            slotProps={{ htmlInput: { min: 1, max: MAX } }} onChange={(e) => setPages(e.target.value === '' ? '' : String(Math.min(Math.max(1, Math.trunc(Number(e.target.value) || 1)), MAX)))} />
          <Box sx={{ mt: 1 }}><CrawlPrice maxPages={n} pagesLeft={room?.pagesLeft ?? null} /></Box>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setAsking(false)}>Cancel</Button>
          <ActionButton kind="long" variant="contained" size="medium" label="Start audit" run={start} />
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
AuditCell.propTypes = { ws: PropTypes.string.isRequired, row: PropTypes.object.isRequired, audits: PropTypes.object, room: PropTypes.object, onOpen: PropTypes.func.isRequired };

/** One audit: labelled with the competitor's domain, live while it runs, the crawler's findings once done. */
export function CompetitorAuditView({ ws, crawlId, onClose }) {
  const [tick, setTick] = React.useState(0);
  const { data, loading, error } = useRoomRead('competitor-audit', ws, { id: crawlId }, tick);
  const [open, setOpen] = React.useState(null);
  const audit = data?.audit ?? null;
  const running = audit?.status === 'running';
  React.useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(() => setTick((x) => x + 1), 20_000); // while it runs, as CrawlLive reads a crawl of the site
    return () => clearTimeout(t);
  }, [running, tick]);
  if (loading && !data) return <RoomSkeleton />;
  const issues = Array.isArray(data?.summary?.issues) ? data.summary.issues : [];
  return (
    <Card variant="outlined" sx={{ mb: 2 }} aria-label={`Site audit of ${audit?.domain ?? 'a competitor'}`}>
      <Stack direction="row" sx={{ alignItems: 'center', px: 2, py: 1.5, gap: 1, flexWrap: 'wrap' }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h2">Site audit of {audit?.domain ?? 'a competitor'}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>A competitor&apos;s site, not yours: none of this is in your to-dos, score or alerts.</Typography>
        </Box>
        {audit ? <Pill tone={audit.status === 'done' ? 'success' : audit.status === 'running' ? 'info' : 'neutral'}>{audit.status === 'done' ? `Read ${fmtNum(audit.pagesCrawled ?? 0)} pages · ${fmtDate(audit.finishedAt)}` : audit.status === 'running' ? 'Running' : 'Did not finish'}</Pill> : null}
        <Button color="inherit" size="small" onClick={onClose}>Back to competitors</Button>
      </Stack>
      {error || (!audit && !loading) ? <Box sx={{ p: 2 }}><StateCard kind="error" title={data?.error ?? error ?? 'This audit did not load.'} /></Box> : null}
      {running ? (
        <Typography role="status" variant="body2" sx={{ px: 2, pb: 2 }}>
          Reading pages: {fmtNum(audit.pagesCrawled ?? 0)} of up to {fmtNum(audit.maxPages)} so far. The issues show here when it finishes.
        </Typography>
      ) : null}
      {audit && (audit.status === 'failed' || audit.status === 'cancelled') ? <Box sx={{ p: 2 }}><StateCard kind="error" title="This audit did not finish" text={audit.reason ?? ''} /></Box> : null}
      {data?.note ? <Typography role="status" variant="body2" sx={{ px: 2, pb: 2 }}>{data.note}</Typography> : null}
      {audit?.status === 'done' && data?.summary ? (
        <IssueList issues={issues} group="severity" pages={data.summary.documents == null ? null : Number(data.summary.documents)} onOpen={setOpen} />
      ) : null}
      <Dialog open={Boolean(open)} onClose={() => setOpen(null)} fullWidth maxWidth="sm">
        <DialogTitle>{open ? issueTitle(open) : ''}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1 }}>On {fmtNum(open?.pageCount ?? (open?.samples ?? []).length)} pages of {audit?.domain}. Some of them:</Typography>
          {(open?.samples ?? []).slice(0, 20).map((u) => {
            const url = typeof u === 'string' ? u : u?.url;
            return url ? <Typography key={url} variant="body2" component="div" sx={{ wordBreak: 'break-all' }}><a href={url} target="_blank" rel="noreferrer noopener">{url}</a></Typography> : null;
          })}
        </DialogContent>
        <DialogActions><Button color="inherit" onClick={() => setOpen(null)}>Close</Button></DialogActions>
      </Dialog>
    </Card>
  );
}
CompetitorAuditView.propTypes = { ws: PropTypes.string.isRequired, crawlId: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired };
