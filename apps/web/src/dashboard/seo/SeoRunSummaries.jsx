import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { useSeoJson } from './seoApi';
import { siteCaption } from './labels';
import { getIssueDescriptor } from './audit-issues';
import TableScroll from '../components/TableScroll';
import { HEAD_12, PIN_FIRST } from './phone-table';

/**
 * CVL-461 S41 (seo_run_summaries) — EACH PAST SCAN'S NUMBERS, KEPT AFTER ITS PAGES ARE GONE.
 *
 * The crawler keeps every finished scan's counts past retention (S7 keeps only the last two full scans' pages): when
 * it ran, the pages it read, and its most common problems as "12 of 340 pages" — of the pages that problem's checks
 * answered on. Each scan's own figures, side by side; nothing is subtracted between two. Off (or no kept scans): nothing.
 */
export function problemLine(i) {
  const title = getIssueDescriptor(i.issueId)?.title ?? i.issueId;
  const n = i.pagesAffected.toLocaleString('en-US');
  return typeof i.pagesChecked === 'number'
    ? `${title}: ${n} of ${i.pagesChecked.toLocaleString('en-US')} pages`
    : `${title}: ${n} ${i.pagesAffected === 1 ? 'page' : 'pages'}`;
}

export default function SeoRunSummaries({ ws, tick = 0 }) {
  const { data, error } = useSeoJson('audit/history', ws, tick);
  const scans = !error && Array.isArray(data?.scans) ? data.scans : [];
  if (scans.length === 0) return null;
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" component="h2">Each scan&apos;s numbers</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          Kept for every finished scan, after its pages are cleared. Each problem is counted out of the pages it was checked on.
        </Typography>
        <Box sx={{ mt: 1 }}><TableScroll label="Each scan's numbers">
          <Table size="small" aria-label="Each scan's numbers" sx={PIN_FIRST}>
            <TableHead sx={HEAD_12}>
              <TableRow>
                <TableCell>Finished</TableCell>
                <TableCell>Pages read</TableCell>
                <TableCell>Most common problems</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {scans.map((s) => (
                <TableRow key={s.runId}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{siteCaption(s.finishedAt ?? s.startedAt)}</TableCell>
                  <TableCell>{typeof s.documents === 'number' ? s.documents.toLocaleString('en-US') : 'Not recorded'}</TableCell>
                  <TableCell>
                    {s.issues.length === 0 ? 'None found' : s.issues.map((i) => <div key={i.issueId}>{problemLine(i)}</div>)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll></Box>
      </CardContent>
    </Card>
  );
}
SeoRunSummaries.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number };
