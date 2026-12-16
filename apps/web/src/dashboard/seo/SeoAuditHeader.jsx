import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import WarningAmberRounded from '@mui/icons-material/WarningAmberRounded';
import { SEVERITIES } from '../internals/severity';
import { crawlChip } from '../internals/evidence';
import { hostOf } from './labels';
import { crawlLine, exportQuery } from './audit-header';
import { runningLabel } from './run-kind';
import { viewsOf } from './tabs';
import { ActionButton, showRefusal } from './room/action';

/**
 * R3 — THE SITE AUDIT'S AREA HEADER, one for Findings, All pages and Crawl
 * history (SEO-WAVE2; open-seo `audit-results`: the site, a status chip, one
 * line naming the crawl).
 *
 * S24's "Download this crawl (XLSX)" sits on the line that names the crawl in
 * view, so every view exports the crawl it is showing. The file is built by
 * GET /seo/audit/export from the crawler's rows; reading it buys nothing.
 * A refusal is said here in the door's own words, never a broken download.
 */

const STATUS = {
  done: 'Done',
  posted: 'Crawling',
  running: 'Crawling',
  failed: 'Did not finish',
};

/** The file name the door sent, or a plain one. */
function fileNameOf(disposition) {
  const m = /filename="?([^";]+)"?/i.exec(String(disposition ?? ''));
  return m ? m[1] : 'crawl.xlsx';
}

/**
 * "Download this crawl (XLSX)": fetched, then handed to the browser as a file. CVL-482 3.6 (owner Q8): a Short press —
 * "Building the file…" on the click, then a tick; a refusal is the banner's real reason (the server's own sentence).
 * `label`: Site audit's header calls it Export.
 */
export function DownloadCrawl({ ws, run, label = 'Download this crawl (XLSX)' }) {
  const href = exportQuery(ws, run);
  if (!href) return null;
  const refuse = (reason) => showRefusal({ what: 'the file', reason, next: 'Press it again in a minute.' });
  const download = async () => {
    try {
      const res = await fetch(href);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        refuse(typeof body?.reason === 'string' ? body.reason : 'The file could not be built just now. Nothing about the crawl changed.');
        return false;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileNameOf(res.headers.get('content-disposition'));
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return true;
    } catch {
      refuse('The file could not be built just now. Nothing about the crawl changed.');
      return false;
    }
  };
  return (
    <ActionButton kind="short" label={label} busyLabel="Building the file…" doneLabel="Downloaded" run={download}
      startIcon={<FileDownloadOutlined />} sx={{ flexShrink: 0 }} />
  );
}
DownloadCrawl.propTypes = { ws: PropTypes.string.isRequired, run: PropTypes.object, label: PropTypes.string };

/** One amber line beside the crawl it is about: the page limit, the crawl's age. */
export function HeaderNote({ children }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mt: 1 }}>
      <WarningAmberRounded fontSize="small" sx={{ color: SEVERITIES.warn.ink, mt: '2px' }} aria-hidden />
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{children}</Typography>
    </Stack>
  );
}
HeaderNote.propTypes = { children: PropTypes.node };

/**
 * @param {object} props
 * @param {string} props.ws
 * @param {object | null} props.run the crawl in view (what the view shows)
 * @param {object | null} [props.latest] the newest crawl of the site, when it is not the one in view
 * @param {string | null} [props.siteUrl] the workspace's site, for a site with no crawl
 * @param {React.ReactNode} [props.actions] the view's own buttons (Findings: settings, crawl)
 * @param {string[]} [props.notes] amber lines about the crawl in view
 * @param {React.ReactNode} [props.children] anything said under the line
 */
export default function SeoAuditHeader({ ws, run, latest = null, siteUrl = null, actions = null, notes = [], children = null }) {
  const host = hostOf(run?.summary?.run?.startUrl ?? siteUrl ?? '') || null;
  // The room's own name for this place when there is no site to name: the
  // label comes from tabs.js, never spelled here (seo-grid-tabs.test.ts).
  const title = host ?? viewsOf('site').find((v) => { return v.key === 'findings'; })?.group ?? 'Your site';
  const newest = latest ?? run;
  const line = crawlLine(run);
  return (
    <Card variant="outlined" component="section" aria-labelledby="seo-audit-header">
      <CardContent>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} useFlexGap sx={{ alignItems: { sm: 'center' } }}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexGrow: 1, flexWrap: 'wrap', minWidth: 0 }}>
            <Typography id="seo-audit-header" variant="h6" component="h2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
            {newest?.status ? (
              <Chip size="small" variant="outlined" label={['posted', 'running'].includes(newest.status) ? runningLabel(newest) : STATUS[newest.status] ?? newest.status} />
            ) : null}
            {/* THE EVIDENCE CHIP ON THE CRAWL (G2-Q6): a crawl fact, dated, and
                deliberately not the word "indexed" — to an owner that means
                Google has the page, the one claim a crawl cannot make. */}
            {run?.status === 'done' ? (
              <Chip size="small" variant="outlined" label={crawlChip(run.finishedAt ?? run.startedAt)} />
            ) : null}
          </Stack>
          {actions ? (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ alignItems: { sm: 'center' } }}>
              {actions}
            </Stack>
          ) : null}
        </Stack>
        {line ? (
          <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary', flexGrow: 1, minWidth: 0 }} data-evidence="crawl-line">
              {line}
            </Typography>
            <DownloadCrawl ws={ws} run={run} />
          </Stack>
        ) : null}
        {notes.filter(Boolean).map((n) => <HeaderNote key={n}>{n}</HeaderNote>)}
        {children ? <Box sx={{ mt: 1 }}>{children}</Box> : null}
      </CardContent>
    </Card>
  );
}

SeoAuditHeader.propTypes = {
  ws: PropTypes.string.isRequired,
  run: PropTypes.object,
  latest: PropTypes.object,
  siteUrl: PropTypes.string,
  actions: PropTypes.node,
  notes: PropTypes.arrayOf(PropTypes.string),
  children: PropTypes.node,
};
