import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import { CHROME_EXTENSION as W, CHROME_EXTENSION_LISTING } from '../../../../../../packages/db/src/owner-words';

/**
 * CVL-906: our Chrome extension on the AI apps page. Two steps: install it from the store, then (optional) a
 * read-only token for its My site tab. The published package (v2.0.0) takes a personal access token and only reads
 * (GET /api/tools/<name>); its own help says read-only is enough, which the Developer page's "Read everything" makes.
 * Step 2 shows only to a seat that may make a token (the owner, or the API access right): the mint refuses any other.
 */
export function ChromeExtensionCard({ ws, mayMakeToken }) {
  return (
    <Card variant="outlined" component="section" aria-label={W.name} sx={{ mt: 4 }}>
      <CardContent>
        <Typography component="h3" variant="h6">{W.name}</Typography>
        <Typography variant="subtitle2" sx={{ mt: 0.5 }}>{W.title}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 640 }}>{W.what}</Typography>
        <Typography component="ol" variant="body2" sx={{ pl: 2.5, mt: 1.5, mb: 0, '& > li + li': { mt: 1.5 } }}>
          <li>
            {W.step1}{' '}
            <Button size="small" variant="contained" href={CHROME_EXTENSION_LISTING} target="_blank" rel="noopener noreferrer" sx={{ ml: 1 }}>{W.install}</Button>
          </li>
          {mayMakeToken ? (
            <li>
              {W.step2}{' '}
              <Button size="small" variant="outlined" href={`#/developer?ws=${encodeURIComponent(ws ?? '')}`} sx={{ ml: 1 }}>{W.makeToken}</Button>
            </li>
          ) : null}
        </Typography>
      </CardContent>
    </Card>
  );
}

ChromeExtensionCard.propTypes = { ws: PropTypes.string, mayMakeToken: PropTypes.bool };
