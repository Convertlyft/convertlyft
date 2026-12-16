import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';

// CVL-388 S36b/S37: 14 more days of Pro for a Free account that already had its trial, when the server says the
// offer is open (GET /connect/billing reoffer.available; the rule is reoffer-sql.mjs). The re-offer email links
// here. One button, the same words as the SEO room's offer; taking it is POST /connect/billing/trial-reoffer.
export default function ReofferCard({ ws, onTaken }) {
  const [state, setState] = React.useState('open');
  const take = async () => {
    setState('busy');
    const res = await connectCall('/connect/billing/trial-reoffer', { method: 'POST', body: { ws } });
    setState(res.status === 200 ? 'taken' : 'refused');
    if (res.status === 200) onTaken?.();
  };
  return (
    <Card variant="outlined" data-reoffer-card>
      <CardContent>
        <Stack spacing={1}>
          <Typography variant="h6" component="h2">Try Pro free for 14 more days</Typography>
          {state === 'taken' ? (
            <Typography variant="body2">Your 14 days of Pro start now. Nothing is charged.</Typography>
          ) : (
            <>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Pro at 10,000 visits a month for 14 days. No card and nothing charged; your account goes back to Free on its own.
              </Typography>
              {state === 'refused' && (
                <Typography variant="body2" role="alert">This offer is not open for this account right now.</Typography>
              )}
              <div>
                <Button variant="contained" disabled={state === 'busy'} onClick={take}>Start the free trial</Button>
              </div>
            </>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}

ReofferCard.propTypes = { ws: PropTypes.string.isRequired, onTaken: PropTypes.func };
