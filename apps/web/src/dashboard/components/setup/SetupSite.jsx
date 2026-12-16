import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { MARKET_COUNTRIES } from '../../seo/market-guess';
import { SEO_ROOM as W, SETUP_WAYS as S } from '../../../../../../packages/db/src/owner-words';

// Step 1 — Your site (app audit 2026-09-30, 01-first-day/setup). One field,
// one helper line that says what the address is for. A refusal is amber under
// the field — a gate, not a fault — and never red. The field is plain text: an
// [removed when published: a note that named a real site or a private business detail]
//
// ONE QUESTION (review 2026-11-12: new sign-ups left this screen within
// seconds). The cursor is in the field when the step opens, and the country is
// one line, not a 94-option list: the guess with its reason and Change, or an
// optional link. Never a silent default — the line says what will be saved.

export const SITE_HELP =
  'The address people visit. We read its homepage once to pick the right instructions — that changes nothing on your site. You can change it later in Settings.';

/** Under the open country list: why we ask (or the guess's reason), and that this is only the first country (SEO › Settings › Site & market, "+ Add market"). */
export const countryHelp = (reason) => `${reason ? `${reason}.` : W.pickCountry} ${S.moreCountries}`;

export default function SetupSite({ address, onAddress, onSave, onSkip, saving, error, country = '', countryReason = null, onCountry = null }) {
  const warn = error ? { color: SEVERITIES.warn.ink } : { color: 'text.secondary' };
  const [changing, setChanging] = React.useState(false);
  const picked = MARKET_COUNTRIES.find((c) => String(c.code) === String(country));
  return (
    <Box component="form" noValidate onSubmit={onSave}>
      <Typography component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 600, mb: 2, outline: 'none' }}>Where is your site?</Typography>
      <FormControl sx={{ width: '100%', maxWidth: 480 }}>
        <FormLabel htmlFor="setup-site-url">Site address</FormLabel>
        <TextField
          id="setup-site-url"
          name="site_url"
          placeholder="yoursite.com"
          size="small"
          fullWidth
          autoFocus
          autoComplete="url"
          value={address}
          onChange={(e) => onAddress(e.target.value)}
          helperText={error ?? SITE_HELP}
          slotProps={{
            htmlInput: { inputMode: 'url', 'aria-invalid': error ? 'true' : undefined },
            formHelperText: { role: error ? 'alert' : undefined, sx: { mx: 0, mt: 0.75, fontSize: 12, lineHeight: 1.5, ...warn } },
          }}
          sx={{ '& .MuiOutlinedInput-root': { minHeight: { xs: 44, sm: 0 }, ...(error ? { borderColor: SEVERITIES.warn.ink } : {}) } }}
        />
      </FormControl>
      {/* S4 (owner ruling 2026-10-15 Q5): one line — where the customers are. Filled in from the
          address when it names a country, with the reason; saving the step confirms it. */}
      {onCountry && !changing ? (
        <Typography variant="body2" sx={{ mt: 2, maxWidth: 480, color: 'text.secondary' }}>
          {picked ? `${W.customersIn} ${picked.label}. ${countryReason ? `${countryReason}. ` : ''}` : null}
          <Link component="button" type="button" variant="body2" onClick={() => setChanging(true)} sx={{ verticalAlign: 'baseline', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -12, bottom: -12 } }}>
            {picked ? S.change : S.customersOptional}
          </Link>
        </Typography>
      ) : null}
      {onCountry && changing ? (
        <FormControl sx={{ width: '100%', maxWidth: 480, mt: 2 }}>
          <FormLabel id="setup-site-country-label" htmlFor="setup-site-country">{W.customersIn}</FormLabel>
          <TextField id="setup-site-country" select size="small" fullWidth value={country} onChange={(e) => onCountry(e.target.value)}
            helperText={countryHelp(countryReason)}
            // labelId: the list is announced by the label above it (a label's htmlFor does not name MUI's list button).
            slotProps={{ select: { labelId: 'setup-site-country-label' }, formHelperText: { sx: { mx: 0, mt: 0.75, fontSize: 12, lineHeight: 1.5, color: 'text.secondary' } } }}>
            {MARKET_COUNTRIES.map((c) => <MenuItem key={c.code} value={c.code}>{c.label}</MenuItem>)}
          </TextField>
        </FormControl>
      ) : null}
      <Box
        sx={{
          display: 'flex',
          flexDirection: { xs: 'column-reverse', sm: 'row' },
          alignItems: { xs: 'stretch', sm: 'center' },
          gap: { xs: 0.5, sm: 1 },
          mt: 3,
        }}
      >
        <Button color="inherit" size="small" variant="text" onClick={onSkip} sx={{ color: 'text.secondary' }}>Skip for now</Button>
        <Box sx={{ flex: 1, display: { xs: 'none', sm: 'block' } }} />
        <Button type="submit" size="small" variant="contained" disabled={saving || address.trim() === ''}>
          {saving ? 'Saving…' : 'Save and look at my site'}
        </Button>
      </Box>
    </Box>
  );
}

SetupSite.propTypes = {
  address: PropTypes.string,
  error: PropTypes.string,
  onAddress: PropTypes.func,
  onSave: PropTypes.func,
  onSkip: PropTypes.func,
  saving: PropTypes.bool,
  country: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  countryReason: PropTypes.string,
  onCountry: PropTypes.func,
};
