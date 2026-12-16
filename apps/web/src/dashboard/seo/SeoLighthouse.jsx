import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../internals/severity';
import { fetchDoor } from './expert-door';
import { ActionButton, WaitingCard } from './room/action';
import {
  BANDS, LAB_ROWS, LIGHTHOUSE_DOOR, SCORE_ROWS, STRATEGIES, labValue, lighthouseCaption, lighthouseQuery,
  lighthouseRefusal, scoreBand,
} from './lighthouse-view';

/**
 * P9 — GOOGLE'S LIGHTHOUSE ON THIS PAGE, ON A PRESS.
 *
 * Nothing is asked of Google until the owner presses "Run Google's speed test
 * on this page": opening the drawer, sorting the grid or turning a page never
 * runs it. One press is one request to the room's door, which asks Google once
 * for this page only. The answer is shown, dated and called a lab load; it is
 * not stored. A refusal is a sentence and never a score of 0.
 *
 * The words and bands are lighthouse-view.js; this lays them out.
 */

function ScoreTile({ label, value }) {
  const band = scoreBand(value);
  const tone = band ? BANDS[band] : null;
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{label}</Typography>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.5 }}>
        <Typography variant="h6" component="p" sx={{ color: tone ? SEVERITIES[tone.tone].ink : 'text.secondary' }}>
          {value ?? '—'}
        </Typography>
        {/* The band word beside the colour, always: colour alone is not a label. */}
        <Chip size="small" label={tone ? tone.word : 'No score'} sx={tone ? tinted(tone.tone) : undefined} />
      </Stack>
    </Box>
  );
}
ScoreTile.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.number };

export default function SeoLighthouse({ ws, run, url }) {
  const [strategy, setStrategy] = React.useState('mobile');
  const [answer, setAnswer] = React.useState({ state: 'idle', page: null, status: null, body: null });

  // CVL-482 3.6 (owner Q8): a Long press — pressed at once, then a waiting card in place until Google answers; a
  // refusal is said here, in the drawer (a banner would sit behind it), with its reason.
  const press = async () => {
    setAnswer({ state: 'loading', page: null, status: null, body: null });
    try {
      const page = await fetchDoor(LIGHTHOUSE_DOOR, lighthouseQuery({ ws, run, url, strategy }));
      setAnswer({ state: 'ready', page, status: 200, body: null });
      return true;
    } catch (error) {
      setAnswer({ state: 'refused', page: null, status: error?.status ?? null, body: error?.body ?? null });
      return false;
    }
  };

  const loading = answer.state === 'loading';
  const page = answer.state === 'ready' ? answer.page : null;
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <ToggleButtonGroup
          size="small" exclusive value={strategy} aria-label="Test as"
          onChange={(_, next) => { if (next) setStrategy(next); }}
        >
          {STRATEGIES.map((s) => (
            <ToggleButton key={s.key} value={s.key} disabled={loading} sx={{ minHeight: 40, px: 1.5 }}>{s.label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
        <ActionButton kind="long" label="Run Google’s speed test on this page" disabled={loading} run={press} />
      </Stack>
      {loading ? (
        // The result is not stored, so this card does not offer to leave.
        <WaitingCard title="Google is loading the page — this takes up to a minute." leave={false}
          steps={[{ key: 'load', label: 'Loading the page', state: 'now' }, { key: 'score', label: 'Scoring it', state: 'todo' }]} />
      ) : null}
      {answer.state === 'refused' ? (
        <Typography variant="body2" role="alert" sx={{ color: SEVERITIES.warn.ink }}>
          {lighthouseRefusal(answer.status, answer.body)}
        </Typography>
      ) : null}
      {page ? (
        <>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 1 }}>
            {SCORE_ROWS.map((r) => <ScoreTile key={r.key} label={r.label} value={page.scores?.[r.key] ?? null} />)}
          </Box>
          <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 1, m: 0 }}>
            {LAB_ROWS.map((r) => (
              <Box key={r.key}>
                <Typography component="dt" variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                  {`${r.label} · ${r.name}`}
                </Typography>
                <Typography component="dd" variant="body2" sx={{ m: 0 }}>{labValue(r.key, page.lab?.[r.key])}</Typography>
              </Box>
            ))}
          </Box>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {lighthouseCaption(page)}
            {page.finalUrl && page.finalUrl !== page.url ? ` Google ended up on ${page.finalUrl}.` : ''}
          </Typography>
        </>
      ) : null}
    </Stack>
  );
}

SeoLighthouse.propTypes = {
  /** The workspace the crawl belongs to. */
  ws: PropTypes.string.isRequired,
  /** The crawl the page was read in (`seo_audit_runs.id`): the door checks the page is on its site. */
  run: PropTypes.string.isRequired,
  /** The page to test. */
  url: PropTypes.string.isRequired,
};
