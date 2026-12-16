import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { versionName } from '../../internals/swap-test-logic';

// G3: the owner's tests, by status. A draft can be checked version by version
// and launched; a running test's numbers are in the results card below.
const STATUS = { draft: 'Draft — nobody sees it yet', running: 'Running', stopped: 'Stopped' };

export default function TestList({ tests, busy, onPreview, onLaunch, onStop }) {
  if (!tests?.length) return null;
  return (
    <Card variant="outlined" component="section" aria-labelledby="swaps-tests" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography id="swaps-tests" component="h3" variant="subtitle2" sx={{ mb: 1 }}>Tests</Typography>
      {tests.map((t) => (
        <Box key={t.id} sx={{ py: 1.25, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{t.name}</Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
            {`${STATUS[t.status] ?? t.status} · ${t.arms_split.map((p, i) => `${versionName(i)} ${p}%`).join(' · ')}`}
          </Typography>
          {t.stop_line ? <Typography variant="body2" sx={{ mt: 0.5 }}>{t.stop_line}</Typography> : null}
          {t.status === 'running' ? (
            <Button size="small" variant="outlined" disabled={busy} onClick={() => onStop(t)} sx={{ mt: 1 }}>Pause test</Button>
          ) : null}
          {t.status === 'draft' ? (
            <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {t.arms.filter((a) => a.arm !== 'control').map((a, i) => (
                <Button key={a.swap_id} size="small" variant="outlined" onClick={() => onPreview({ id: a.swap_id })}>{`See ${versionName(i + 1)}`}</Button>
              ))}
              <Button size="small" variant="contained" disabled={busy} onClick={() => onLaunch(t)}>Launch test</Button>
            </Box>
          ) : null}
        </Box>
      ))}
    </Card>
  );
}

TestList.propTypes = {
  busy: PropTypes.bool,
  onLaunch: PropTypes.func.isRequired,
  onStop: PropTypes.func.isRequired,
  onPreview: PropTypes.func.isRequired,
  tests: PropTypes.array,
};
