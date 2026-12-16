import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ROOMS, SEO_REPORTS as W } from '../../../../../packages/db/src/owner-words';
import { Pill, RoomSkeleton, StateCard } from '../seo/room/kit';
import { fmtDate, fmtNum } from '../seo/room/format';
import { roomAction, sayRefusal, useRoomRead } from '../seo/room/api';
import { ActionButton } from '../seo/room/action';
import CrawlReport from '../seo/CrawlReport';
import { connectCall } from '../internals/connect-call';
import { checkoutRefusal } from '../internals/billing-logic';
import { useSeoReportsOn } from '../internals/seoReportsOn';
import { reportUrlFromHash } from '../internals/report-prefill';

// CVL-540 — SEO reports (owner, 2026-10-27): type any website, get its full SEO report, pay with credits.
// The balance, the pack and the reports come from GET /seo/reports (apps/web/seo-reports.mjs); a report is
// the crawl API's crawl_jobs run. Words: GLOSSARY D33 (this page says "credits"; no other screen does).

const statusPill = (r) => (r.status === 'done'
  ? <Pill tone="success">{`${W.ready} · ${fmtNum(r.pagesCrawled ?? 0)} ${r.pagesCrawled === 1 ? W.pageRead : W.pagesRead}`}</Pill> // CVL-580 L12: "1 page read"
  : r.status === 'running' ? <Pill tone="info">{W.running}</Pill> : <Pill tone="neutral">{W.failed}</Pill>);

const pathOf = (url) => { try { const u = new URL(url); return `${u.pathname}${u.search}` || '/'; } catch { return String(url ?? ''); } };
const tap = { minHeight: 44 }; // CVL-616: every press on an opened report is a 44 px tap on a phone
const WEB = /^https?:\/\//i;

/** CVL-616: what Run it again uses before the press, as the form above says it ("Free scan" / "Uses up to N credits."). */
const againLine = (audit, price) => (audit.maxPages <= price.freePages ? W.freeScan
  : `${W.upTo} ${fmtNum(audit.maxPages * price.creditsPerPage)} ${W.creditsWord}.`);

/** CVL-616: a crawl the crawler has dropped can only be read again: the same site and page limit, a new report. */
function RunAgain({ ws, audit, price, onStarted }) {
  const again = async () => {
    const r = await roomAction('seo-report', ws, { url: audit.domain, max_pages: audit.maxPages });
    if (!r.ok) return sayRefusal(W.runAgain, r);
    onStarted();
    return true;
  };
  return (
    <Stack sx={{ alignItems: 'flex-start', gap: 0.5 }}>
      <ActionButton kind="long" variant="contained" size="medium" label={W.runAgain} run={again} sx={tap} />
      {price ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{againLine(audit, price)}</Typography> : null}
    </Stack>
  );
}
RunAgain.propTypes = { ws: PropTypes.string.isRequired, audit: PropTypes.object.isRequired, price: PropTypes.object, onStarted: PropTypes.func.isRequired };

/** CVL-616: the Pages tab — the crawl's pages from the crawler, a page at a time, only once the tab is open. */
export function ReportPages({ ws, crawlId, again }) {
  const [after, setAfter] = React.useState(null);
  const [earlier, setEarlier] = React.useState([]); // the pages of the reads before this one
  const { data, loading, error } = useRoomRead('report/pages', ws, after ? { id: crawlId, after } : { id: crawlId });
  // While Show more reads, the read still holds the page before it (kept on screen): shown once, in `earlier`.
  const rows = [...earlier, ...(loading && earlier.length > 0 ? [] : Array.isArray(data?.pages) ? data.pages : [])];
  if (data?.gone) return <Box sx={{ p: 2 }}><StateCard kind="failed" title={W.gone} text={W.pagesGone} action={again} /></Box>;
  if ((error || data?.error) && rows.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="failed" title={W.pagesError} /></Box>;
  if (!data && loading) return <Box sx={{ p: 2 }}><RoomSkeleton /></Box>;
  if (rows.length === 0) return <Box sx={{ p: 2 }}><StateCard kind="nothing" title={W.pagesEmpty} /></Box>;
  return (
    <Box role="list" aria-label={W.pagesTab}>
      {rows.map((p) => (
        <Box role="listitem" key={p.url} data-page={p.url} sx={{ px: 2, py: 0.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            {/* An address the crawler holds is linked only when it is a web address (review #1795), in the room's link style. */}
            <Link href={WEB.test(p.url ?? '') ? p.url : undefined} target="_blank" rel="noreferrer noopener" title={p.url} underline="hover"
              sx={{ ...tap, display: 'flex', alignItems: 'center', flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>{pathOf(p.url)}</Link>
            {p.status != null ? <Pill tone={p.status < 300 ? 'success' : p.status < 400 ? 'info' : 'error'}>{String(p.status)}</Pill> : null}
          </Stack>
          {p.title || p.indexable ? (
            <Typography variant="body2" sx={{ color: 'text.secondary', fontSize: 12, pb: 0.5, overflowWrap: 'anywhere' }}>{[p.title, p.indexable].filter(Boolean).join(' · ')}</Typography>
          ) : null}
        </Box>
      ))}
      {data?.next ? (
        <Box sx={{ p: 1 }}><Button sx={tap} disabled={loading} onClick={() => { setEarlier(rows); setAfter(data.next); }}>{W.showMore}</Button></Box>
      ) : null}
    </Box>
  );
}
ReportPages.propTypes = { ws: PropTypes.string.isRequired, crawlId: PropTypes.string.isRequired, again: PropTypes.node };

/** One opened report: its progress while it runs; once done, CrawlReport from the stored copy (CVL-616). */
export function Report({ ws, crawlId, onBack, price = null }) {
  const [tick, setTick] = React.useState(0);
  const { data, loading, error } = useRoomRead('report', ws, { id: crawlId }, tick);
  const audit = data?.audit ?? null;
  const running = audit?.status === 'running';
  React.useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(() => setTick((x) => x + 1), 20_000);
    return () => clearTimeout(t);
  }, [running, tick]);
  if (loading && !data) return <RoomSkeleton />;
  const again = audit ? <RunAgain ws={ws} audit={audit} price={price} onStarted={onBack} /> : null;
  const read = audit?.pagesCrawled ?? 0;
  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Stack direction="row" sx={{ alignItems: 'center', mb: 2, gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="h5" component="h1" sx={{ flexGrow: 1, minWidth: 0, wordBreak: 'break-all' }}>{audit?.domain ?? ''}</Typography>
        {audit ? statusPill(audit) : null}
        <Button color="inherit" sx={tap} onClick={onBack}>{W.back}</Button>
      </Stack>
      {error || (!audit && !loading) ? <StateCard kind="error" title={data?.error ?? error ?? W.failed} /> : null}
      {running ? (
        <Card variant="outlined" sx={{ p: 2, mb: 2 }} role="status">
          <Typography variant="body1">{`${W.running}: ${fmtNum(read)} ${W.of} ${fmtNum(audit.maxPages)} ${W.pagesRead}.`}</Typography>
          <LinearProgress variant="determinate" value={Math.min(100, (100 * read) / Math.max(1, audit.maxPages))} sx={{ my: 1.5 }} aria-hidden />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{W.notReady}</Typography>
        </Card>
      ) : null}
      {audit && (audit.status === 'failed' || audit.status === 'cancelled') ? <StateCard kind="error" title={W.failed} text={audit.reason ?? ''} action={again} /> : null}
      {data?.gone ? <StateCard kind="failed" title={W.gone} text={W.goneText} action={again} /> : null}
      {data?.note ? <Typography role="status" variant="body2" sx={{ mb: 2 }}>{data.note}</Typography> : null}
      {audit?.status === 'done' && data?.summary ? (
        <CrawlReport summary={data.summary} pagesCrawled={audit.pagesCrawled ?? null} pages={<ReportPages ws={ws} crawlId={crawlId} again={again} />} />
      ) : null}
    </Box>
  );
}
Report.propTypes = { ws: PropTypes.string.isRequired, crawlId: PropTypes.string.isRequired, onBack: PropTypes.func.isRequired, price: PropTypes.object };

export default function SeoReportsGrid({ ws, off = null }) {
  const [tick, setTick] = React.useState(0);
  const [openId, setOpenId] = React.useState(null);
  // CVL-560: #/seo-reports?url= (the free scan's Continue link) fills the address in; nothing starts until Get the report.
  const [url, setUrl] = React.useState(() => (typeof window === 'undefined' ? '' : reportUrlFromHash(window.location.hash)));
  const [pages, setPages] = React.useState('');
  const [refusal, setRefusal] = React.useState(null);
  const { data, loading, error } = useRoomRead('reports', ws, {}, tick);
  const flagOn = useSeoReportsOn(ws);
  const running = (data?.reports ?? []).some((r) => r.status === 'running');
  React.useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(() => setTick((x) => x + 1), 20_000);
    return () => clearTimeout(t);
  }, [running, tick]);
  if (loading && !data) return <RoomSkeleton />;
  // seo_reports off (the read says so, or the read failed and the sidebar's probe says off): the room this page is
  // on master. On and the read failed: the error, never hidden.
  // No site yet (a fresh load before the roster) or nothing read: wait, or the default room when the flag is off.
  if (!data && !error) return flagOn === false ? off : <RoomSkeleton />;
  if (data?.on === false || (!data && error && flagOn === false)) return off;
  if (!data && error && flagOn === null) return <RoomSkeleton />;
  if (error || data?.error) return <StateCard kind="error" title={data?.error ?? error} />;
  if (openId) {
    return <Report ws={ws} crawlId={openId} price={{ freePages: data.freePages, creditsPerPage: data.creditsPerPage }} onBack={() => { setOpenId(null); setTick((x) => x + 1); }} />;
  }
  const max = data.maxPages;
  const n = pages === '' ? data.defaultPages : Number(pages);
  const pack = data.pack;

  const start = async () => {
    setRefusal(null);
    const r = await roomAction('seo-report', ws, { url, max_pages: n });
    if (!r.ok) { setRefusal(r.body?.reason ?? r.reason ?? null); return sayRefusal(W.run, r); }
    setUrl('');
    setTick((x) => x + 1);
    return true;
  };
  const buy = async () => {
    const res = await connectCall('/connect/billing/checkout', { method: 'POST', body: { ws, kind: 'topup', packs: 1, price_version: pack?.priceVersion ?? null } });
    if (res.status === 200 && res.body?.url) { window.location.href = res.body.url; return true; }
    setRefusal(checkoutRefusal(res.body));
    return false;
  };

  return (
    // CVL-580: the room is as wide as the header row, like every room (page-width.test.ts); a 960px box sat centred
    // in the shell's column with ~100px of empty side on each side at 1440.
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography variant="h4" component="h1">{ROOMS.seoReports.heading}</Typography>
      <Typography variant="body1" sx={{ color: 'text.secondary', mb: 2 }}>{ROOMS.seoReports.subtitle}</Typography>

      <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 2, alignItems: { sm: 'center' } }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{W.balance}</Typography>
            <Typography variant="h5" component="p">{fmtNum(data.balance)}</Typography>
            {data.balance < 0 ? <Typography variant="body2" sx={{ color: 'warning.main' }}>{W.owed}</Typography> : null}
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{`${data.creditsPerPage} ${W.perPage}`}</Typography>
            {data.pagesLeft > 0 ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{`${fmtNum(data.pagesLeft)} ${W.freeLeft}`}</Typography> : null}
            {data.held > 0 ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{`${fmtNum(data.held)} ${W.held}`}</Typography> : null}
          </Box>
          {pack ? (
            // CVL-580: secondary (white). The room's one primary is "Get the report"; two blue buttons a card apart
            // left no single next step.
            <ActionButton kind="long" variant="outlined" size="medium"
              label={`${W.buy} · $${fmtNum(pack.usd)} ${W.packFor} ${fmtNum(pack.credits)} ${W.creditsWord}`} run={buy} />
          ) : null}
        </Stack>
      </Card>

      <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 2 }}>
          <TextField label={W.address} placeholder="example.com" size="small" fullWidth value={url} onChange={(e) => setUrl(e.target.value)} />
          <TextField label={`${W.pages} (1–${fmtNum(max)})`} type="number" size="small" sx={{ minWidth: 180 }} value={pages === '' ? String(data.defaultPages) : pages}
            slotProps={{ htmlInput: { min: 1, max } }}
            onChange={(e) => setPages(e.target.value === '' ? '' : String(Math.min(Math.max(1, Math.trunc(Number(e.target.value) || 1)), max)))} />
          <ActionButton kind="long" variant="contained" size="medium" label={W.run} run={start} disabled={!url.trim()} />
        </Stack>
        <Typography variant="body2" sx={{ mt: 1 }}>{W.rule}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{n <= data.freePages ? W.freeScan : `${W.upTo} ${fmtNum(n * data.creditsPerPage)} ${W.creditsWord}. ${W.payRead}`}</Typography>
        {refusal ? <Typography role="alert" variant="body2" sx={{ mt: 1, color: 'warning.main' }}>{refusal}</Typography> : null}
      </Card>

      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>{W.yours}</Typography>
      {data.reports.length === 0 ? <StateCard kind="nothing" title={W.empty} /> : (
        <Card variant="outlined">
          {data.reports.map((r) => (
            <Stack key={r.crawlId} direction="row" sx={{ alignItems: 'center', gap: 1, px: 2, py: 1.25, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 }, flexWrap: 'wrap' }}>
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography variant="body1" sx={{ wordBreak: 'break-all' }}>{r.domain}</Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>{fmtDate(r.startedAt)}</Typography>
              </Box>
              {statusPill(r)}
              <Button size="small" onClick={() => setOpenId(r.crawlId)}>{W.open}</Button>
            </Stack>
          ))}
        </Card>
      )}
    </Box>
  );
}
SeoReportsGrid.propTypes = { ws: PropTypes.string.isRequired, off: PropTypes.node };
