import * as React from 'react';
import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import { useSeoJson } from './seoApi';
import { isNative } from './audit-native';
import { readWhiteLabel } from './share-links';
import { legacyLabel } from './tabs';
import SeoAuditHeader from './SeoAuditHeader';
import Button from '@mui/material/Button';
import { reportHref } from './share-links';
import SeoWhiteLabel from './SeoWhiteLabel';

/**
 * R3 — REPORTS & SETUP: where open-seo keeps its reports, and where ours go
 * (SEO-WAVE2 navigation; coordinator 2026-10-06). The share card (S30) and the
 * white-label settings (S31) used to hang under Findings; they are MOUNTED
 * here instead, unchanged — every word, read and press is S31's own
 * (SeoShareReport.jsx, SeoWhiteLabel.jsx, share-links.js). Only where they sit
 * moved.
 *
 * Reports opens on the newest crawl of the site, named in the same area header
 * the Site audit screens carry, so the owner can see which crawl a link shares.
 *
 * Wave 5 (C): under the share card, "Reports made" lists every link made in
 * the workspace, live, expired or revoked (SeoReportsMade.jsx), so the card no
 * longer repeats the live ones. A link made in the card re-reads the list.
 */
export const REPORT_LINE =
  'Open this crawl’s report to read or print it. Links that open without signing in are switched off: anyone you want to read it signs in to Convertlyft.';

export default function SeoReportsSection({ ws, tick }) {
  const { data, error } = useSeoJson('audit', ws, tick);
  if (error || !data) return <LiveState error={error} loading={!data} what="this site’s crawl reports" shape="section" />;
  const latest = data.latest ?? null;
  const summary = latest?.summary ?? null;
  const native = isNative(summary);
  const shareable = latest?.status === 'done' && native && latest?.source !== 'list';
  return (
    <Stack spacing={2}>
      <SeoAuditHeader ws={ws} run={latest} siteUrl={data.siteUrl ?? null} />
      {latest == null ? (
        <EmptyState>
          {`No crawl has run for this site yet, so there is no report yet. Crawl it from ${legacyLabel('audit') ?? 'the crawl screen'} and its report opens from here.`}
        </EmptyState>
      ) : (
        <>
          {/* CVL-388 S28: open it and print it, signed in. Links that open without signing in are switched off. */}
          <Card variant="outlined" data-report-open="">
            <CardContent>
              <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
                <Typography variant="body2">{REPORT_LINE}</Typography>
                <Button variant="outlined" disabled={!shareable} href={reportHref(import.meta.env.BASE_URL, ws)} target="_blank" rel="noopener">
                  Open the report
                </Button>
              </Stack>
            </CardContent>
          </Card>
        </>
      )}
    </Stack>
  );
}

SeoReportsSection.propTypes = {
  ws: PropTypes.string.isRequired,
  tick: PropTypes.number,
};

/**
 * S31 — THE WHITE-LABEL SETTINGS on a screen of their own: the brand and the
 * agency's domain that share links are opened on. Read the way the share card
 * reads them (readWhiteLabel), and shown to the owner only, as there.
 */
export function SeoWhiteLabelSection({ ws, brandOnly = false }) {
  const [answer, setAnswer] = React.useState({ state: 'loading', settings: null });
  React.useEffect(() => {
    let cancelled = false;
    setAnswer({ state: 'loading', settings: null });
    readWhiteLabel(ws).then((next) => { if (!cancelled) setAnswer(next); });
    return () => { cancelled = true; };
  }, [ws]);
  if (answer.state === 'loading') return <LiveState error={false} loading what="the white-label settings" shape="section" />;
  if (answer.state === 'owner') {
    return (
      <SeoWhiteLabel ws={ws} settings={answer.settings} brandOnly={brandOnly} onChange={(settings) => setAnswer({ state: 'owner', settings })} />
    );
  }
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {answer.state === 'not-owner'
            ? 'Only the owner of this workspace can set the brand and the domain its reports are shared on.'
            : 'The white-label settings could not be read just now. Nothing was changed.'}
        </Typography>
      </CardContent>
    </Card>
  );
}

SeoWhiteLabelSection.propTypes = { ws: PropTypes.string.isRequired, brandOnly: PropTypes.bool };
