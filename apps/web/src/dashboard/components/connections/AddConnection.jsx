import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import ProviderMark from './ProviderMark';
import { Paused } from './LinkedRow';
import { SEVERITIES } from '../../internals/severity';
import { COPY, PROVIDERS, custodySentence, usedBy } from '../../internals/connectionsPage';

/**
 * C: "Add a connection" — one row per provider with a working connect lane that
 * is not linked yet, in the fixed order (Search Console first, GitHub last), and
 * the page's only custody sentence, naming Pipedream. One Connect is contained
 * at most: the ?connect= target, or the first row when nothing is linked.
 */

const TONE_INK = { win: SEVERITIES.win.ink, warn: SEVERITIES.warn.ink };

function AddRow({ provider, first, primary, highlight, paused, busy, waiting, note, onAct }) {
  const P = PROVIDERS[provider];
  const pages = usedBy(provider).map((p) => p.label);
  return (
    <Box
      id={`connection-${provider}`}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '32px minmax(0, 1fr)', sm: '36px minmax(0, 1fr) auto' },
        gridTemplateAreas: { xs: '"mark txt" "note note" "act act"', sm: '"mark txt act" "mark note note"' },
        alignItems: 'center',
        minHeight: 72,
        px: 2,
        py: { xs: 2, sm: 1.5 },
        borderTop: first ? 0 : 1,
        borderColor: 'divider',
        ...(highlight && { boxShadow: (t) => `inset 0 0 0 2px ${(t.vars || t).palette.primary.main}`, borderRadius: 1.5 }),
      }}
    >
      <Box sx={{ gridArea: 'mark', alignSelf: 'start', pt: '1px' }}>
        <ProviderMark provider={provider} />
      </Box>
      <Box sx={{ gridArea: 'txt', minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {P.name}
        </Typography>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>
          {P.adds}
        </Typography>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>
          {pages.length ? `Used by ${pages.join(', ')}` : 'No page uses it yet'}
        </Typography>
      </Box>
      <Box sx={{ gridArea: 'act', display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, flexWrap: 'wrap', justifyContent: 'flex-end', gap: 0.5, pl: { sm: 3 }, pt: { xs: 1.5, sm: 0 } }}>
        {waiting ? (
          <>
            <Button variant="outlined" size="small" disabled sx={{ minHeight: { xs: 40, sm: 'auto' } }}>
              {COPY.waiting}
            </Button>
            <Button color="inherit" variant="text" size="small" onClick={() => onAct('stopwait', provider)}>
              Stop waiting
            </Button>
          </>
        ) : (
          <Paused paused={paused}>
            <Button
              variant={primary ? 'contained' : 'outlined'}
              size="small"
              disabled={paused || Boolean(busy)}
              onClick={() => onAct('connect', provider)}
              sx={{ minHeight: { xs: 40, sm: 'auto' }, width: { xs: '100%', sm: 'auto' }, whiteSpace: 'nowrap' }}
            >
              {busy === 'connect' ? (provider === 'github' ? 'Opening…' : 'Opening Pipedream…') : `Connect ${P.short}`}
            </Button>
          </Paused>
        )}
      </Box>
      {note && (
        <Typography variant="body2" role="status" sx={{ gridArea: 'note', mt: 1, color: note.tone ? TONE_INK[note.tone] : 'text.primary' }}>
          {note.text}
          {note.action && (
            <Button variant="text" size="small" onClick={note.action.onClick} sx={{ ml: 1, verticalAlign: 'baseline' }}>
              {note.action.label}
            </Button>
          )}
        </Typography>
      )}
    </Box>
  );
}

AddRow.propTypes = {
  busy: PropTypes.string,
  first: PropTypes.bool,
  highlight: PropTypes.bool,
  note: PropTypes.shape({ action: PropTypes.object, text: PropTypes.string, tone: PropTypes.string }),
  onAct: PropTypes.func.isRequired,
  paused: PropTypes.bool,
  primary: PropTypes.bool,
  provider: PropTypes.string.isRequired,
  waiting: PropTypes.bool,
};

export default function AddConnection({ providers, rowProps }) {
  if (!providers.length) return null;
  return (
    <Box component="section" aria-labelledby="add-connection-h" sx={{ mt: 4 }}>
      <Typography id="add-connection-h" component="h3" variant="subtitle1" sx={{ fontWeight: 600, mb: 0.5 }}>
        Add a connection
      </Typography>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', maxWidth: '96ch', mb: 1.25 }}>
        {custodySentence(providers)}
      </Typography>
      <Card variant="outlined" sx={{ p: 0, overflow: 'hidden' }}>
        {providers.map((p, i) => (
          <AddRow key={p} provider={p} first={i === 0} {...rowProps(p)} />
        ))}
      </Card>
    </Box>
  );
}

AddConnection.propTypes = {
  providers: PropTypes.array.isRequired,
  rowProps: PropTypes.func.isRequired,
};
