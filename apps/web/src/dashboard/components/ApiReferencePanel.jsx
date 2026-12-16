import * as React from 'react';
import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import { SEVERITIES, tinted } from '../internals/severity';
import { MONO } from './Copyable';
import {
  capabilityGroups,
  filterGroups,
  groupCounts,
  reachSubtitle,
  referenceState,
} from '../internals/api-reference';

// SECTION 3, "What each scope reaches" — the capability index, at the foot of
// the Developer page (redesign, app audit 2026-09-30). It is reference
// material for after a token exists, so it sits below the create flow rather
// than behind a tab. Everything on it is read off the capability manifest the
// server publishes; see `internals/api-reference.js` for the derivation and
// for what was taken from the Linear, Sentry and PostHog references.
//
// Kept from the panel it replaces: grouped by scope family, collapsed, the
// counts in each heading (now without the zero), the substring search that
// opens what it found, and the no-match line. The authentication example, the
// MCP facts, the limits and the conformance rows moved to "Using a token"
// (developer/UsingTokenCard.jsx).

const quiet = { color: 'text.secondary' };
const WRITES_TITLE = 'A token with this scope can change something, not only read';

const WritesChip = () => (
  <Chip size="small" label="writes" title={WRITES_TITLE} sx={{ ...tinted(SEVERITIES.warn.color), height: 20, fontSize: 11 }} />
);

/** The scopes one capability demands, or the honest sentence when it demands none. */
function Needs({ scopes }) {
  if (scopes.length === 0) {
    return (
      <Typography variant="caption" sx={{ ...quiet, display: 'block', mt: 0.5 }}>
        Needs no scope — any token is enough.
      </Typography>
    );
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
      <Typography variant="caption" sx={{ ...quiet, mr: 0.25 }}>
        Needs
      </Typography>
      {scopes.map((scope) => (
        <Chip key={scope} size="small" label={scope} sx={{ ...MONO, fontSize: 11, height: 20, ...tinted(SEVERITIES.info.color) }} />
      ))}
    </Box>
  );
}

Needs.propTypes = { scopes: PropTypes.array };

/** One HTTP call. `route.what` is written for an owner; the window line is per published value, no fallback. */
function Endpoint({ route }) {
  return (
    <Box sx={{ py: 1, borderBottom: 1, borderColor: 'divider', '&:last-child': { borderBottom: 0 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        <Typography sx={{ ...MONO, fontWeight: 600, overflowWrap: 'anywhere' }}>
          {route.method} {route.path}
        </Typography>
        {route.method !== 'GET' && <WritesChip />}
      </Box>
      <Typography variant="body2" sx={{ mt: 0.25 }}>
        {route.what}
      </Typography>
      {/* A write route carries no `window` key at all, and the fallback that
          used to cover it described the one call that writes as reading. */}
      {route.window === 'from-to' && (
        <Typography variant="caption" sx={{ ...quiet, display: 'block' }}>
          Takes a date range: from and to.
        </Typography>
      )}
      {route.window === 'none' && (
        <Typography variant="caption" sx={{ ...quiet, display: 'block' }}>
          Takes no date range — its answer is all time.
        </Typography>
      )}
      <Needs scopes={route.scopes ?? []} />
    </Box>
  );
}

Endpoint.propTypes = { route: PropTypes.object };

/** One tool, and the HTTP call it mirrors when the manifest pairs them. */
function Entry({ entry }) {
  const { tool, endpoints, scopes, writes } = entry;
  if (!tool) return <Endpoint route={endpoints[0]} />;
  return (
    <Box sx={{ py: 1, borderBottom: 1, borderColor: 'divider', '&:last-child': { borderBottom: 0 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        <Typography sx={{ ...MONO, fontWeight: 600, overflowWrap: 'anywhere' }}>{tool.name}</Typography>
        {writes && <WritesChip />}
      </Box>
      <Typography variant="body2" sx={{ mt: 0.25 }}>
        {tool.description ?? tool.title}
      </Typography>
      <Needs scopes={scopes} />
      {tool?.narrow_with?.length > 0 && (
        <Typography variant="caption" sx={{ ...quiet, display: 'block', mt: 0.5 }}>
          Narrow it with: {tool.narrow_with.join(', ')}.
        </Typography>
      )}
      {endpoints.length > 0 && (
        <Box sx={{ pl: 2, mt: 0.5, borderLeft: 2, borderColor: 'divider' }}>
          {endpoints.map((route) => (
            <Endpoint key={`${route.method} ${route.path}`} route={route} />
          ))}
        </Box>
      )}
    </Box>
  );
}

Entry.propTypes = { entry: PropTypes.object };

const Overline = ({ children }) => (
  <Typography variant="overline" sx={{ ...quiet, display: 'block', lineHeight: 1.5, letterSpacing: '0.06em', mt: 1.25 }}>
    {children}
  </Typography>
);

Overline.propTypes = { children: PropTypes.node };

export default function ApiReferencePanel({ manifest, failed, onRetry }) {
  const headingId = React.useId();
  const [query, setQuery] = React.useState('');
  // WHICH SECTIONS ARE OPEN IS STATE HERE, not left to the accordion's own
  // uncontrolled default. That default is read once, at mount, so a section
  // already on screen stayed shut while the counts under its closed heading
  // changed — searching for "memory" and watching nothing open is worse than
  // offering no search at all.
  const [opened, setOpened] = React.useState([]);
  const state = referenceState(manifest, failed);
  const groups = React.useMemo(() => capabilityGroups(manifest), [manifest]);
  const shown = React.useMemo(() => filterGroups(groups, query), [groups, query]);
  const searching = query.trim().length > 0;

  let body;
  if (state === 'loading') {
    body = <Alert severity="info" sx={{ mt: 2 }}>Reading what this server offers…</Alert>;
  } else if (state === 'unavailable') {
    // THE SERVER BEING DOWN IS SAID, NOT SHOWN AS EMPTINESS — and not called
    // "not broken" either, because the server is in fact not answering.
    body = (
      <Alert
        severity="info"
        sx={{ mt: 2 }}
        action={
          onRetry ? (
            <Button size="small" color="inherit" onClick={onRetry}>
              Try again
            </Button>
          ) : null
        }
      >
        The API server did not answer, so we will not guess at what each scope reaches.
      </Alert>
    );
  } else {
    body = (
      <>
        <TextField
          size="small"
          type="search"
          placeholder="Find a tool or call"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          slotProps={{
            htmlInput: { 'aria-label': 'Find a tool or call' },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRoundedIcon fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
          sx={{ mt: 2, width: { xs: '100%', sm: 360 } }}
        />
        {shown.length === 0 ? (
          <Typography variant="body2" sx={{ ...quiet, mt: 2 }}>
            Nothing here matches &ldquo;{query}&rdquo;. That is the whole list — if it is not above, this server does not do it.
          </Typography>
        ) : (
          <Box sx={{ mt: 1.75, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
            {shown.map((group) => {
              const tools = group.entries.filter((e) => e.tool);
              const calls = group.entries.filter((e) => !e.tool);
              return (
                <Accordion
                  key={group.key}
                  disableGutters
                  square
                  elevation={0}
                  expanded={searching || opened.includes(group.key)}
                  // C26: a folded group draws its title only. Kept mounted, the folded tools and calls were
                  // 1,277 of Developer's 1,687 elements on prod, drawn again on every visit.
                  slotProps={{ transition: { unmountOnExit: true } }}
                  onChange={() =>
                    setOpened((prev) =>
                      prev.includes(group.key) ? prev.filter((k) => k !== group.key) : [...prev, group.key],
                    )
                  }
                  // One bordered box with dividers, like the token list above it,
                  // rather than the theme's separate card per accordion.
                  sx={{ border: 0, borderRadius: 0, mb: 0, '&:not(:last-of-type)': { borderBottom: 1, borderColor: 'divider' }, '&::before': { display: 'none' } }}
                >
                  <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                    <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 0.75 }}>
                      <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{group.title}</Typography>
                      <Typography variant="caption" sx={quiet}>{groupCounts(group)}</Typography>
                    </Box>
                  </AccordionSummary>
                  <AccordionDetails sx={{ pt: 0 }}>
                    {tools.length > 0 && <Overline>MCP tools</Overline>}
                    {tools.map((entry) => (
                      <Entry key={entry.key} entry={entry} />
                    ))}
                    {calls.length > 0 && <Overline>HTTP calls</Overline>}
                    {calls.map((entry) => (
                      <Entry key={entry.key} entry={entry} />
                    ))}
                  </AccordionDetails>
                </Accordion>
              );
            })}
          </Box>
        )}
      </>
    );
  }

  return (
    <Card variant="outlined" component="section" aria-labelledby={headingId} sx={{ p: { xs: 0.5, sm: 1 } }}>
      <CardContent>
        <Typography component="h3" variant="subtitle2" id={headingId}>
          What each scope reaches
        </Typography>
        {state === 'ready' && (
          <Typography variant="body2" sx={{ ...quiet, mt: 0.5, maxWidth: '72ch' }}>
            {reachSubtitle(manifest)}
          </Typography>
        )}
        {body}
      </CardContent>
    </Card>
  );
}

ApiReferencePanel.propTypes = {
  manifest: PropTypes.object,
  failed: PropTypes.bool,
  onRetry: PropTypes.func,
};
