import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ShoppingCartOutlinedIcon from '@mui/icons-material/ShoppingCartOutlined';
import { SEVERITIES, tinted } from '../../internals/severity';

// A visit's steps under the page they happened on (Sessions redesign, brief
// change 6): a numbered circle and the page's path (never cut), its clock time,
// time on the page and how far they scrolled; then each step with its offset
// from the first. Colour by meaning only: green a sale or lead, amber a click
// that did nothing, red an error, primary the steps towards a sale.

const DOT = { win: SEVERITIES.win.ink, warn: SEVERITIES.warn.ink, broken: SEVERITIES.broken.ink, towards: 'primary.main', plain: 'text.disabled' };
const INK = { win: SEVERITIES.win.ink, warn: 'text.primary', broken: 'text.primary', towards: 'text.primary', plain: 'text.primary' };
const MONO = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };

function Head({ g }) {
  const facts = [g.time, g.spent, g.scrolled != null ? `scrolled to ${g.scrolled}%` : null].filter(Boolean).join(' · ');
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Box
        aria-hidden
        sx={{ width: 22, height: 22, borderRadius: '50%', border: '1px solid', borderColor: 'divider', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'text.secondary', flexShrink: 0, mt: '1px' }}
      >
        {g.checkout ? <ShoppingCartOutlinedIcon sx={{ fontSize: 14 }} /> : g.n ?? ''}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" title={g.checkout ? g.path : undefined} sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {g.checkout ? 'Checkout' : g.path || '(no page)'}
        </Typography>
        {facts && <Typography variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{facts}</Typography>}
      </Box>
    </Stack>
  );
}

Head.propTypes = { g: PropTypes.object.isRequired };

export default function VisitSteps({ groups, flash, narrow }) {
  return (
    <Stack spacing={2}>
      {groups.map((g, gi) => (
        <Box key={`${gi}-${g.time}`} component="section" aria-label={g.checkout ? 'Checkout' : `Page ${g.n ?? ''} ${g.path}`.trim()}>
          <Head g={g} />
          {g.steps.length > 0 && (
            <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0, pl: '34px' }}>
              {g.steps.map((s) => (
                <Box
                  component="li"
                  key={s.index}
                  data-step={s.index}
                  sx={{
                    display: 'flex',
                    flexWrap: narrow ? 'wrap' : 'nowrap',
                    alignItems: 'baseline',
                    gap: 1,
                    py: 0.5,
                    borderRadius: 1,
                    outline: flash === s.index ? '2px solid' : 'none',
                    outlineColor: 'primary.main',
                  }}
                >
                  <Box aria-hidden sx={{ width: 9, height: 9, borderRadius: '50%', bgcolor: DOT[s.tone], flexShrink: 0, alignSelf: 'center' }} />
                  <Typography
                    variant="body2"
                    component="div" // QA-045: it holds a Chip (a div), which a <p> may not
                    sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', color: INK[s.tone], fontWeight: s.tone === 'towards' ? 600 : 400, ...(s.mono ? MONO : null) }}
                  >
                    {s.text}
                    {s.count > 1 && ` · ${s.count} times`}
                    {s.tag && <Chip size="small" label={s.tag} sx={{ ...tinted(s.tone), ml: 1, height: 20 }} />}
                    {s.range && (
                      <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{s.range}</Typography>
                    )}
                  </Typography>
                  {s.offset && (
                    <Typography variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums', width: narrow ? '100%' : 'auto', pl: narrow ? '17px' : 0 }}>
                      {s.offset}
                    </Typography>
                  )}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      ))}
    </Stack>
  );
}

VisitSteps.propTypes = {
  flash: PropTypes.number,
  groups: PropTypes.array.isRequired,
  narrow: PropTypes.bool,
};
