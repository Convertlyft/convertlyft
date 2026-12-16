import * as React from 'react';
import PropTypes from 'prop-types';
import Autocomplete from '@mui/material/Autocomplete';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { findMarket, marketKey, marketLabel } from './markets';
import { SEO_SETUP as T } from '../../../../../../packages/db/src/owner-words';

/** Views that read the primary market whatever the switcher says (touch-ups #8). */
const PRIMARY_ONLY = {
  research: 'Keyword research starts in your primary market; pick another country for one search',
  domain: 'Domain overview starts in your primary market; pick another country for one lookup',
  ai: 'AI visibility checks your primary market',
};
const AUTOCOMPLETE_FROM = 6;

/**
 * App touch-ups #8 — the room's market switcher. Shown only when the site
 * tracks two or more markets; the choice lives in the URL (`market` = the full
 * key "2784-en-desktop"), so every screen reads it and a link keeps it. Plain
 * select up to five markets, a searchable list beyond. The default is the
 * primary market. Research and AI visibility say plainly that they use the
 * primary market instead of offering a switch that would not change them.
 */
export default function MarketBar({ view, room, params, setParams }) {
  const markets = room?.markets ?? [];
  const primary = markets.find((m) => m.primary) ?? markets[0] ?? null;
  // Setup and Settings manage markets; the audit, drafts, backlinks and one keyword's page are not per market.
  if (!primary || ['setup', 'settings', 'audit', 'drafts', 'backlinks', 'keyword'].includes(view)) return null;
  if (PRIMARY_ONLY[view]) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        {/* CVL-482 3.6 (inventory: MISLEADING): a link to the section that changes it, by its real name. */}
        {PRIMARY_ONLY[view]}: {marketLabel(primary)}.{' '}
        <Link component="button" type="button" onClick={() => setParams({ view: 'settings', tab: 'site', market: undefined, cursor: undefined })} sx={{ verticalAlign: 'baseline' }}>{T.changeMarket}</Link>
      </Typography>
    );
  }
  if (markets.length < 2) return null;
  const current = findMarket(markets, params?.market) ?? primary;
  const pick = (m) => setParams({ market: m && marketKey(m) !== marketKey(primary) ? marketKey(m) : undefined, cursor: undefined });
  return (
    <Stack direction="row" sx={{ mb: 1, justifyContent: 'flex-end' }}>
      {markets.length >= AUTOCOMPLETE_FROM ? (
        <Autocomplete
          size="small"
          options={markets}
          value={current}
          disableClearable
          getOptionLabel={(m) => `${marketLabel(m)}${m.primary ? ' · primary' : ''}`}
          isOptionEqualToValue={(a, b) => marketKey(a) === marketKey(b)}
          onChange={(_, m) => pick(m)}
          sx={{ minWidth: { xs: '100%', sm: 320 }, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 36 } } }}
          renderInput={(p) => <TextField {...p} label="Market" />}
        />
      ) : (
        <TextField
          select
          size="small"
          label="Market"
          value={marketKey(current)}
          onChange={(e) => pick(markets.find((m) => marketKey(m) === e.target.value))}
          // CVL-482 3.6 (owner Q8): the tap rule for the switch's box (44 px on a phone, 36 on a computer).
          sx={{ minWidth: { xs: '100%', sm: 280 }, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 36 } } }}
        >
          {markets.map((m) => <MenuItem key={marketKey(m)} value={marketKey(m)} sx={{ minHeight: 44 }}>{marketLabel(m)}{m.primary ? ' · primary' : ''}</MenuItem>)}
        </TextField>
      )}
    </Stack>
  );
}
MarketBar.propTypes = { view: PropTypes.string, room: PropTypes.object, params: PropTypes.object, setParams: PropTypes.func.isRequired };
