import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { hostOf, utcCaption } from './labels';
import { loginOutcome, nativeFindings, notAssessedNote } from './audit-native';
import { cardContext, issueCard } from './issue-card';
import SeoScoreCard from './SeoScoreCard';
import SeoIssueCard from './SeoIssueCard';
import SeoNotAssessed from './SeoNotAssessed';
import { reportSections } from '../../../seo-share-report.mjs';
import { reportOutline } from './report-sections';

/**
 * ONE CRAWL'S REPORT, FOR SOMEBODY WITHOUT AN ACCOUNT (SEO-1 story 30).
 *
 * What a share link opens and what the PDF prints: the room's own audit of one
 * crawl — S21's score card, S22's issue cards, the "Not assessed on this
 * crawl" list — built by the SAME components from the SAME stored crawl,
 * cut down by projectReport() (seo-share-report.mjs) to what these three read.
 * The test renders this from a link's payload and from the whole stored crawl
 * and holds the two to the same bytes, so a client never reads a second
 * rendering of the room's findings.
 *
 * ONE CRAWL, AND NOTHING ABOUT ANY OTHER (Q18). There is no Past audits table
 * here and no comparison of any kind: the report is dated by its own crawl and
 * says what that crawl found. A comparison is not hidden — it has nothing to be
 * computed from, because the payload carries one run.
 *
 * NOTHING ABOUT THE WORKSPACE. The title is the crawled site's host, read off
 * the crawl's own start address; who owns the workspace, what it is called and
 * who shared the link are not on the page.
 *
 * ONLY ITS SECTIONS (wave 3, unit D). A link made with a report template
 * carries some of the three (`report.sections`); the others were never sent,
 * and the opening sentence says they were left out (report-sections.js). A
 * payload with no list is the whole report, as every link before templates.
 */
export default function SeoReport({ report }) {
  const summary = report?.summary ?? null;
  const rows = report?.rows ?? [];
  // CVL-461 S13: in the room's one fix-first order while seo_shared_order is on (the server says so).
  const { findings, withheld } = nativeFindings(summary, { sharedOrder: report?.sharedOrder === true });
  // HELD BACK, COUNTED, AS IN THE ROOM. The page's own gate (the copy table)
  // counts here; the build's gate counted on the server, which sends the
  // number and not the findings (seo-share-report.mjs `unproven`).
  const notShown = withheld + Number(summary?.unproven ?? 0);
  const login = loginOutcome(summary);
  const notAssessed = notAssessedNote(summary);
  const cards = React.useMemo(() => cardContext(summary, rows), [summary, rows]);
  const host = hostOf(summary?.run?.startUrl ?? '');
  const sections = reportSections(report?.sections ?? null);

  return (
    <Stack spacing={2} data-report="">
      <Box component="header">
        <Typography variant="h4">{host ? `SEO audit of ${host}` : 'SEO audit'}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          {report?.crawledAt ? `One crawl, finished ${utcCaption(report.crawledAt)}. ` : 'One crawl. '}
          {reportOutline(sections)}
        </Typography>
      </Box>

      {/* The room's own note on a login that failed or that the site ended
          part-way: what follows is part of the site, or none of it. */}
      {login ? (
        <Alert severity={login.state === 'not-assessed' ? 'warning' : 'info'}>
          <strong>{login.title}.</strong> {login.text}
        </Alert>
      ) : null}

      {/* A2 — pages a bot wall or a rate limit answered: not assessed, never broken. */}
      {notAssessed ? (
        <Alert severity="info">
          <strong>{notAssessed.title}.</strong> {notAssessed.text}
        </Alert>
      ) : null}

      {sections.includes('score') ? <SeoScoreCard score={summary?.score} crawler={summary?.crawler} /> : null}

      {sections.includes('findings') ? (
        <>
          <Typography variant="h6" component="h2">What the crawl found</Typography>
          {notShown > 0 || summary?.truncated === true ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {/* The room's sentences, word for word (SeoAuditNative.jsx). */}
              {summary?.truncated === true ? 'The crawl was larger than we store, so what is below is part of it. ' : ''}
              {notShown > 0
                ? `${notShown} issue${notShown === 1 ? ' is' : 's are'} not shown: we have not checked the wording against `
                  + 'what the check measures yet.'
                : ''}
            </Typography>
          ) : null}
          {findings.length === 0 ? (
            <Card variant="outlined">
              <CardContent>
                <Typography variant="body2">Nothing we can show you was found on this crawl.</Typography>
              </CardContent>
            </Card>
          ) : (
            findings.map((finding) => <SeoIssueCard key={finding.id} card={issueCard(finding, cards)} />)
          )}
        </>
      ) : null}

      {sections.includes('not-assessed') ? <SeoNotAssessed score={summary?.score} crawler={summary?.crawler} /> : null}
    </Stack>
  );
}

SeoReport.propTypes = {
  /** projectReport()'s payload: { contract, crawledAt, summary, rows }. */
  report: PropTypes.shape({
    crawledAt: PropTypes.string,
    sections: PropTypes.arrayOf(PropTypes.string),
    summary: PropTypes.object,
    rows: PropTypes.array,
  }).isRequired,
};
