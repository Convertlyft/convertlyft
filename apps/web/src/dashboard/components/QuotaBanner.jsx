import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import { paymentFailedLine, quotaBannerLines } from '../internals/usage-logic';

// THE QUOTA BANNER (pricing spec §5.5, §5.7), on every room but Plans &
// billing (which draws the meters itself): a meter at 80% or past its limit, a
// replay pause, a failed payment in its grace period. Amber = a leak to act
// on, never decoration; the one button opens the page that acts on it. Reads
// `/connect/usage` (any member) and `/connect/billing` (the owner; a 403 is
// simply no banner line) once per site.

export default function QuotaBanner({ ws, page, authed, onNavigate, mayBill = true }) {
  const [lines, setLines] = React.useState([]);
  const [failed, setFailed] = React.useState(null);

  React.useEffect(() => {
    if (!ws || !authed) return undefined;
    let cancelled = false;
    setLines([]);
    setFailed(null);
    connectCall(`/connect/usage?ws=${ws}`).then((res) => {
      if (!cancelled && res.status === 200) setLines(quotaBannerLines(res.body));
    });
    // CVL-388 S7: only a seat with the billing right asks (internals/seat.js); a 403 is a console error.
    if (mayBill) {
      connectCall(`/connect/billing?ws=${ws}`).then((res) => {
        if (!cancelled && res.status === 200) setFailed(paymentFailedLine(res.body?.payment));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [ws, authed, mayBill]);

  if (page === 'billing') return null;
  const all = [...(failed ? [failed] : []), ...lines];
  if (all.length === 0) return null;

  return (
    <Box
      sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' }, border: '1px solid', borderColor: SEVERITIES.warn.ink, borderRadius: 1, px: 2, py: 1 }}
      role="status"
    >
      <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Stack spacing={0.25} sx={{ flexGrow: 1 }}>
          {all.map((line) => (
            <Typography key={line} variant="body2" sx={{ color: SEVERITIES.warn.ink }}>{line}</Typography>
          ))}
        </Stack>
        {onNavigate && (
          <Button size="small" variant="outlined" onClick={() => onNavigate('billing')}>Plans & billing</Button>
        )}
      </Stack>
    </Box>
  );
}

QuotaBanner.propTypes = {
  authed: PropTypes.bool,
  onNavigate: PropTypes.func,
  page: PropTypes.string,
  ws: PropTypes.string,
  mayBill: PropTypes.bool,
};
