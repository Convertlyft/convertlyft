import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { channelTitle } from '../../../../../../packages/db/src/digest-action';
import { GITHUB_CONNECTOR } from '../../../../../../packages/db/src/features';
import { useLiveJson } from '../../internals/useLiveJson';
import { midCut, stageChoices } from '../../internals/alert-catalogue';

/**
 * Pick the one step, page or account a rule watches — from things that exist
 * (app audit 2026-09-30, 06-follow-up/alerts). The old free-text box took any
 * string, and the check compares with ===, so anything an owner would naturally
 * type made an alert that could never fire.
 *
 *   steps     the stage model's fixed keys, named as the Funnels page names them
 *   pages     /heatmap-pages, one entry per path in the order it returns, searchable
 *   accounts  /connections, named through channelTitle
 *
 * Fetched only while the picker is open.
 */

/** The choices one picker offers, from what its read returned. */
/** @param {string} kind @param {any} body @param {string | null} [siteType] */
export function subjectChoices(kind, body, siteType = null) {
  if (kind === 'stage') return stageChoices(siteType);
  if (kind === 'path') {
    const seen = new Set();
    return (Array.isArray(body?.pages) ? body.pages : [])
      .map((p) => p?.path)
      .filter((p) => typeof p === 'string' && p !== '' && !seen.has(p) && seen.add(p))
      .map((p) => ({ value: p, label: p === '/' ? 'the home page (/)' : p, title: p }));
  }
  const seen = new Set();
  return (Array.isArray(body) ? body : [])
    .filter((r) => (GITHUB_CONNECTOR || r?.provider !== 'github') && r?.status !== 'disconnected' && typeof r?.provider === 'string' && !seen.has(r.provider) && seen.add(r.provider))
    .map((r) => ({ value: r.provider, label: channelTitle(r.provider) }));
}

const SOURCE = { path: (ws) => `/heatmap-pages?ws=${ws}`, provider: (ws) => `/connections?ws=${ws}` };
const NONE = {
  path: 'No pages have reached us from this site yet, so there is none to pick.',
  provider: 'No account is connected to this site, so there is none to pick.',
};

export default function AlertSubjectPicker({ kind, ws, siteType = null, disabled, onPick }) {
  const url = SOURCE[kind] ? SOURCE[kind](ws) : null;
  const { data, error } = useLiveJson(url);
  const [query, setQuery] = React.useState('');
  const loading = Boolean(url) && !data && !error;
  const choices = subjectChoices(kind, data, siteType);
  const q = query.trim().toLowerCase();
  const shown = kind === 'path' && q ? choices.filter((c) => c.value.toLowerCase().includes(q)) : choices;
  return (
    <Box sx={{ mt: 1, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1, maxWidth: 560 }}>
      {kind === 'path' && choices.length > 8 && (
        <TextField
          size="small"
          type="search"
          placeholder="Search your pages"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          slotProps={{ htmlInput: { 'aria-label': 'Search your pages' } }}
          sx={{ mb: 1, width: '100%' }}
        />
      )}
      {loading && <Typography variant="body2" sx={{ color: 'text.secondary', p: 0.5 }}>Loading…</Typography>}
      {error && <Typography variant="body2" sx={{ color: 'text.secondary', p: 0.5 }}>We could not load the list just now, so there is nothing to pick yet.</Typography>}
      {!loading && !error && choices.length === 0 && (
        <Typography variant="body2" sx={{ color: 'text.secondary', p: 0.5 }}>{NONE[kind]}</Typography>
      )}
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', maxHeight: 260, overflowY: 'auto' }}>
        {shown.map((c) => (
          <Button
            key={c.value}
            size="small"
            disabled={disabled}
            title={c.title}
            onClick={() => onPick(c.value, c.label)}
            sx={{ justifyContent: 'flex-start', textAlign: 'left', textTransform: 'none', maxWidth: '100%' }}
          >
            {kind === 'path' ? midCut(c.label, 60) : c.label}
          </Button>
        ))}
      </Box>
    </Box>
  );
}

AlertSubjectPicker.propTypes = {
  disabled: PropTypes.bool,
  kind: PropTypes.oneOf(['stage', 'path', 'provider']).isRequired,
  onPick: PropTypes.func.isRequired,
  ws: PropTypes.string,
  siteType: PropTypes.string,
};
