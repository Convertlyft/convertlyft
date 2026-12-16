import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { byReason, notAssessed } from './not-assessed';

/**
 * NOT ASSESSED ON THIS CRAWL (crawler S22): every proven check that could not
 * look at anything, pillar by pillar, with the crawler's reason — so that a
 * check that never ran is never read as one that ran and found nothing. All
 * the reading is not-assessed.js; this only lays it out.
 */

function Pillar({ pillar }) {
  const groups = byReason(pillar.items);
  const lines = [];
  if (pillar.state === 'not-assessed') {
    lines.push(`${pillar.name} has no score on this crawl (${pillar.display}).`);
  }
  if (pillar.unnamed > 0) {
    lines.push(`${pillar.unnamed} more check${pillar.unnamed === 1 ? '' : 's'} could not run and ${pillar.unnamed === 1 ? 'is' : 'are'} `
      + 'not named here: we have not checked the wording against what the check measures yet.');
  }
  if (pillar.unverified > 0) {
    lines.push(`${pillar.unverified} more check${pillar.unverified === 1 ? '' : 's'} in ${pillar.name} `
      + `${pillar.unverified === 1 ? 'is' : 'are'} not counted on any crawl yet: not proven on test pages, so nothing `
      + `${pillar.unverified === 1 ? 'it finds' : 'they find'} is shown, and ${pillar.unverified === 1 ? 'its' : 'their'} silence is not a pass.`);
  }
  if (groups.length === 0 && lines.length === 0) {
    return (
      <Box>
        <Typography variant="subtitle2" component="p">{pillar.name}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>Every proven check in it could run.</Typography>
      </Box>
    );
  }
  return (
    <Box>
      <Typography variant="subtitle2" component="p">{pillar.name}</Typography>
      {groups.length > 0 ? (
        <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
          {groups.map((g) => (
            <Typography key={g.reason} component="li" variant="body2">
              <Box component="span" sx={{ color: 'text.secondary' }}>{`Not assessed because ${g.reason}: `}</Box>
              {g.items.map((i) => i.title).join(', ')}
            </Typography>
          ))}
        </Box>
      ) : null}
      {lines.map((line) => (
        <Typography key={line} variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{line}</Typography>
      ))}
    </Box>
  );
}
Pillar.propTypes = { pillar: PropTypes.object.isRequired };

export default function SeoNotAssessed({ score, crawler }) {
  const model = notAssessed(score, crawler);
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1">Not assessed on this crawl</Typography>
        {!model ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            This crawl did not say which checks could not run, so a problem missing from the list above is not a pass:
            the check for it may never have looked.
          </Typography>
        ) : (
          <>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, mb: 1.5 }}>
              Proven checks in the four scored pillars that could not look at anything on this crawl. Hearing
              nothing about one of these does not mean it passed: it was never measured. Checks for AI agents are
              outside the score and outside this list.
            </Typography>
            <Stack spacing={1.5}>
              {model.pillars.map((p) => <Pillar key={p.code} pillar={p} />)}
            </Stack>
          </>
        )}
      </CardContent>
    </Card>
  );
}

SeoNotAssessed.propTypes = {
  /** The crawler's stored score (summary.score), or null. */
  score: PropTypes.object,
  /** The crawler build's verdict (summary.crawler), the second gate. */
  crawler: PropTypes.object,
};
