import * as React from 'react';
import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { siteCaption } from './labels';
import { scoreTrend } from './score-view';
import Box from '@mui/material/Box';
import TableScroll from '../components/TableScroll';
import { HEAD_12, PIN_FIRST } from './phone-table';

/**
 * R3 — PAST CRAWLS, moved whole from the Findings view to Crawl history
 * (open-seo's "Previous audits" list sits with its history, not its results).
 *
 * Crawler S21 — each crawl's own score, and a visible break where two were
 * scored on a different basis. No difference between two scores is ever
 * computed.
 */

const STATUS = {
  posted: 'Crawling',
  running: 'Crawling',
  done: 'Done',
  failed: 'Did not finish',
};

export default function SeoPastCrawls({ runs }) {
  const list = Array.isArray(runs) ? runs : [];
  if (list.length === 0) return null;
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" component="h2">Past crawls</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {`${list.length.toLocaleString('en-US')} ${list.length === 1 ? 'crawl' : 'crawls'} of this site, newest first, each with the score it was given then.`}
        </Typography>
        <Box sx={{ mt: 1 }}><TableScroll label="Past crawls">
          <Table size="small" aria-label="Past crawls" sx={PIN_FIRST}>
            <TableHead sx={HEAD_12}>
              <TableRow>
                <TableCell>Started</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Score</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {scoreTrend(list).map((t, i) => (
                <React.Fragment key={t.id ?? i}>
                  {t.breakBefore.length > 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} sx={{ color: 'text.secondary' }}>
                        {`The scores below were worked out differently from the ones above, so the two are not comparable: ${t.breakBefore.join('; ')}.`}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  <TableRow>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{siteCaption(list[i].startedAt)}</TableCell>
                    <TableCell>{STATUS[list[i].status] ?? list[i].status}{list[i].source === 'list' ? ' · re-check of listed pages' : ''}</TableCell>
                    <TableCell>{t.display ?? 'Not scored'}</TableCell>
                  </TableRow>
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
        </TableScroll></Box>
      </CardContent>
    </Card>
  );
}

SeoPastCrawls.propTypes = {
  /** The audit read's `runs`, newest first. */
  runs: PropTypes.array,
};
