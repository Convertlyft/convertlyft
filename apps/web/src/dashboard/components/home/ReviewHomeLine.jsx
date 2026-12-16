import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useLiveJson } from '../../internals/useLiveJson';
import { REVIEW_HOME_DISMISSED, reviewHomeLine } from '../../internals/reviewHome';
import { fileHref } from '../../internals/reviews';
import { REVIEWS } from '../../../../../../packages/db/src/owner-words';

const stored = (key) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const store = (key) => { try { localStorage.setItem(key, '1'); } catch { /* blocked: shows again next time */ } };

/**
 * CVL-519 slice 2 — Home's line under the site name when a monthly (7 days) or weekly (2 days) review is ready:
 * Open · Download PDF through the member-checked 60 s door, and Not now for this browser. The same
 * /connect/reviews read as the menu (one cached answer); while the switch is off it answers 404 and nothing shows.
 */
export default function ReviewHomeLine({ ws }) {
  const { data } = useLiveJson(ws ? `/connect/reviews?ws=${ws}` : null);
  const [closed, setClosed] = React.useState(0);
  const line = reviewHomeLine(data?.reviews, { dismissed: (id) => stored(REVIEW_HOME_DISMISSED(ws, id)) });
  if (!line) return null;
  return (
    <Card variant="outlined" sx={{ px: 2, py: 1.5 }} data-closed={closed}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
        <Typography variant="body2" sx={{ fontWeight: 600, flexGrow: 1 }}>{line.text}</Typography>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
          {/* CVL-580: Open is the line's main action, so it is the blue one; it was grey text beside a white Download. */}
          <Button size="small" variant="contained" href={fileHref(ws, line.id, true)} target="_blank" rel="noopener">{REVIEWS.open}</Button>
          <Button size="small" variant="outlined" href={fileHref(ws, line.id)} sx={{ whiteSpace: 'nowrap' }}>{REVIEWS.download}</Button>
          <Button size="small" color="inherit" onClick={() => { store(REVIEW_HOME_DISMISSED(ws, line.id)); setClosed((n) => n + 1); }}>{REVIEWS.home.notNow}</Button>
        </Stack>
      </Stack>
    </Card>
  );
}

ReviewHomeLine.propTypes = { ws: PropTypes.string };
