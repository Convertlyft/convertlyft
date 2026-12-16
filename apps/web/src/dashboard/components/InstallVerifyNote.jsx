import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { installVerdict } from '../internals/install-verify';
import { formatRoute } from '../internals/route';

/**
 * Whether the tracking snippet is actually sending — beside the numbers it
 * explains. OBS-40.
 *
 * The check itself is not new. `cvl_install_verify` has always measured the
 * install from events we RECEIVED rather than from the file we pushed, and has
 * always separated three cases. This puts the same answer, from the same query,
 * on the page.
 *
 * Home redesigned (app audit 2026-09-30): Home reads /install-verify once
 * (HomeGuide.jsx `useSetup`) and hands the answer here. A tag that never sent
 * anything is Home's first-day card, not this note, and a sending tag needs no
 * note. What is left is the one case an owner must hear about over their
 * numbers: a tag that sent and has gone quiet — amber, a leak, with the way to
 * Install to check it.
 */
export default function InstallVerifyNote({ ws, data }) {
  const verdict = installVerdict(data);
  if (!verdict || verdict.state !== 'silent') return null;
  const severity = SEVERITIES[verdict.severity];
  return (
    <Card variant="outlined" sx={{ borderColor: severity.line, bgcolor: severity.wash }}>
      <CardContent>
        <Typography variant="body2" sx={{ color: severity.ink, fontWeight: 600 }}>
          {verdict.line}
        </Typography>
        {/* Counts, not adjectives — every number here came back from the query.
            The route reads the last day, not the whole history (2026-10-04), so
            the line says only what that reading proves. */}
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          Measured from the events that reached us, not from the code we pushed — so this says whether tracking is
          working, not whether it was installed. None in the last 24 hours. Last one: {data.last_event_at}.{' '}
          <Link href={formatRoute({ page: 'install', ws }, {})} underline="always" sx={{ color: 'text.primary' }}>
            Check the tag in Install ›
          </Link>
        </Typography>
      </CardContent>
    </Card>
  );
}

InstallVerifyNote.propTypes = {
  data: PropTypes.object,
  ws: PropTypes.string,
};
