import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { AI_DID as W } from '../../../../../../packages/db/src/owner-words';
import { aboutLine, activityLines, emptyLine } from '../../internals/ai-app-activity';

// WHAT THEY DID (CVL-910, owner 14 Nov). Under the connected apps: the newest things each AI app asked Convertlyft
// for on this site. One line per call: the app, the tool's own title, when, and a mark only when the call did not
// end well. It shows what an app asked for, never what it was told. Not shown before the first answer or while the
// server cannot read the list; a failed read says so. Pure props, so it renders without a fetch in a test.

export function WhatTheyDid({ read, onRetry }) {
  if (!read || read.state === 'hidden') return null;
  const lines = read.state === 'ready' ? activityLines(read) : [];
  return (
    <Box component="section" aria-labelledby="what-they-did-h" sx={{ mt: 4 }}>
      <Typography id="what-they-did-h" component="h3" variant="h6" sx={{ mb: 0.5 }}>{W.heading}</Typography>
      {read.state !== 'ready' ? (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>{W.tryAgain}</Button>}>
          {W.failed}
        </Alert>
      ) : lines.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{emptyLine(read)}</Typography>
      ) : (
        <>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2, maxWidth: 680 }}>
            {aboutLine(read)}
          </Typography>
          <Card variant="outlined" component="ul" aria-labelledby="what-they-did-h" sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {lines.map((l, i) => (
              <Box
                key={l.key}
                component="li"
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 2, rowGap: 0.25, px: 2, py: 1.25, borderTop: i === 0 ? 0 : 1, borderColor: 'divider' }}
              >
                <Typography variant="body2" sx={{ fontWeight: 600, flex: { xs: '1 1 100%', sm: '0 0 11rem' }, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {l.app}
                </Typography>
                <Typography variant="body2" sx={{ flex: '1 1 14rem', minWidth: 0, overflowWrap: 'anywhere' }}>
                  {l.what}
                  {l.mark ? <Box component="span" sx={{ ml: 1, fontWeight: 600 }}>{l.mark}</Box> : null}
                </Typography>
                <Typography variant="body2" component="time" dateTime={l.at} title={l.title} sx={{ color: 'text.secondary', flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
                  {l.when}
                </Typography>
              </Box>
            ))}
          </Card>
        </>
      )}
    </Box>
  );
}

WhatTheyDid.propTypes = { read: PropTypes.object, onRetry: PropTypes.func };
