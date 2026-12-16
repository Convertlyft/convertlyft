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
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import Copyable, { MONO } from '../Copyable';
import { SEVERITIES, tinted } from '../../internals/severity';
import { authExample, doorCaptions, limitsSentence, mcpFacts, referenceState } from '../../internals/api-reference';
import { conformanceGroups, conformanceSummary, versioningLine } from '../../internals/api-conformance';

// SECTION 2, "Using a token" (Developer redesign, app audit 2026-09-30): what
// used to sit behind a second tab that could not be linked to, as label/value
// rows on the one page — the MCP address, the HTTP origin, ONE check line that
// runs, how often it answers, and the full reference.
//
// Everything is read off the manifest the server publishes. A fact the
// manifest did not publish produces no row: production sends no transport,
// session, era or conformance block, so it shows the five rows and nothing
// else; the local mcp-server publishes those, and they follow as their own
// rows. The spec revision is printed only beside an era (see mcpFacts).

const quiet = { color: 'text.secondary' };

/** A short value with its copy button beside it, rather than a block. */
function CopyInline({ text }) {
  const [copied, setCopied] = React.useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      },
      () => setCopied(false),
    );
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1 }}>
      <Typography sx={{ ...MONO, fontSize: 13.5, overflowWrap: 'anywhere' }}>{text}</Typography>
      <Button size="small" onClick={copy} sx={{ minWidth: 0, px: 1 }}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </Box>
  );
}

CopyInline.propTypes = { text: PropTypes.string };

function Row({ label, children }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '200px minmax(0, 1fr)' },
        columnGap: 2,
        rowGap: 0.5,
        py: { xs: 1.5, sm: 1.75 },
        borderBottom: 1,
        borderColor: 'divider',
        '&:last-of-type': { borderBottom: 0, pb: 0 },
      }}
    >
      <Typography component="dt" variant="body2" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
      <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
        {children}
      </Box>
    </Box>
  );
}

Row.propTypes = { label: PropTypes.string, children: PropTypes.node };

const Caption = ({ children }) => (
  <Typography variant="caption" sx={{ ...quiet, display: 'block', mt: 0.5, maxWidth: '70ch' }}>
    {children}
  </Typography>
);

Caption.propTypes = { children: PropTypes.node };

/**
 * One conformance row: what the standard asks, whether we do it, and why not.
 *
 * AMBER FOR A DEVIATION, NEVER RED. Most of these are deliberate — no
 * authorization server because there is no token issuer, a scope refusal shaped
 * for a model rather than a status-code reader. Amber is the leak colour and
 * that is what a deviation is: something a caller can walk into. Red would say
 * broken, which would be a claim about our own server that is not true.
 * (Moved here from ApiReferencePanel with the redesign; production publishes no
 * conformance block, so this renders only where a server does.)
 */
function ConformanceRow({ row }) {
  const deviates = row.status === 'deviates';
  return (
    <Box sx={{ mb: 2 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Chip size="small" label={deviates ? 'we deviate' : 'we conform'} sx={tinted(deviates ? SEVERITIES.warn.color : SEVERITIES.win.color)} />
        <Typography variant="body2" sx={{ flex: 1, minWidth: 200 }}>
          {row.requirement}
        </Typography>
      </Stack>
      <Typography variant="caption" sx={{ ...quiet, display: 'block', mt: 0.5 }}>
        {row.reason}
      </Typography>
      {/* THE CITATION IS THE POINT. A conformance claim without one is an
          opinion about ourselves. */}
      <Typography variant="caption" sx={{ display: 'block', mt: 0.25, overflowWrap: 'anywhere' }}>
        <Link href={row.citation_url} target="_blank" rel="noreferrer noopener">
          {row.citation_url}
        </Link>
      </Typography>
    </Box>
  );
}

ConformanceRow.propTypes = { row: PropTypes.object };

export default function UsingTokenCard({ manifest, failed, onRetry }) {
  const headingId = React.useId();
  const state = referenceState(manifest, failed);
  const doors = doorCaptions(manifest);
  const auth = authExample(manifest);
  const limits = limitsSentence(manifest);
  const facts = mcpFacts(manifest);
  const endpoint = facts.find((f) => f.label === 'Endpoint');
  const more = facts.filter((f) => f.label !== 'Endpoint');
  const standards = conformanceGroups(manifest);
  const standardsSummary = conformanceSummary(manifest);
  const versioning = versioningLine(manifest);
  const docs = manifest?.docs;

  return (
    <Card variant="outlined" component="section" aria-labelledby={headingId} sx={{ p: { xs: 0.5, sm: 1 } }}>
      <CardContent>
        <Typography component="h3" variant="subtitle2" id={headingId}>
          Using a token
        </Typography>
        {state === 'unavailable' ? (
          <Alert
            severity="info"
            sx={{ mt: 2 }}
            action={
              <Button size="small" color="inherit" onClick={onRetry}>
                Try again
              </Button>
            }
          >
            The API server did not answer, so we will not guess at addresses or limits.
          </Alert>
        ) : (
          <Typography variant="body2" sx={{ ...quiet, mt: 0.5, maxWidth: '72ch' }}>
            Put the token in the Authorization header. A token in a web address is refused, because addresses end up in logs and browser history.
          </Typography>
        )}
        {state === 'loading' && (
          <Alert severity="info" sx={{ mt: 2 }}>
            Reading what this server offers…
          </Alert>
        )}
        {state === 'ready' && (
          <Box component="dl" sx={{ mt: 2, mb: 0, borderTop: 1, borderColor: 'divider' }}>
            {endpoint && (
              <Row label="AI assistant (MCP)">
                <CopyInline text={endpoint.value} />
                <Caption>
                  {doors.mcp} It works on this workspace and nothing else; we store no key for your model and never run your assistant for you.
                </Caption>
              </Row>
            )}
            {doors.origin && (
              <Row label="Script (HTTP)">
                <CopyInline text={doors.origin} />
                <Caption>{doors.http}</Caption>
              </Row>
            )}
            {auth && (
              <Row label="Check a token works">
                <Copyable text={auth.curl} label="Copy" />
                <Caption>Needs no scope, so if this is refused, the token itself is wrong, expired or revoked.</Caption>
              </Row>
            )}
            {limits && (
              <Row label="How often it answers">
                <Typography variant="body2" sx={{ maxWidth: '70ch' }}>
                  {limits}
                </Typography>
              </Row>
            )}
            {more.map((fact) => (
              <Row key={fact.label} label={fact.label}>
                <Typography sx={{ ...MONO, fontSize: 13, overflowWrap: 'anywhere' }}>{fact.value}</Typography>
                {fact.note && <Caption>{fact.note}</Caption>}
              </Row>
            ))}
            {standards.length > 0 && (
              <Row label="Against the MCP spec">
                {standardsSummary && <Caption>{standardsSummary}</Caption>}
                <Box sx={{ mt: 1 }}>
                  {standards.map((group) => (
                    <Accordion
                      key={group.status}
                      disableGutters
                      // THE DEVIATIONS ARE OPEN BY DEFAULT and the conformant rows
                      // are not. A deviation somebody has to click to find is a
                      // deviation they find in production instead.
                      defaultExpanded={group.status === 'deviates'}
                    >
                      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
                          <Typography variant="subtitle2">{group.title}</Typography>
                          <Typography variant="caption" sx={quiet}>
                            {group.count}
                          </Typography>
                        </Stack>
                      </AccordionSummary>
                      <AccordionDetails>
                        {group.rows.map((row) => (
                          <ConformanceRow key={row.id} row={row} />
                        ))}
                      </AccordionDetails>
                    </Accordion>
                  ))}
                </Box>
                {versioning && (
                  <Typography variant="body2" sx={{ ...quiet, mt: 2 }}>
                    <Box component="span" sx={{ fontWeight: 600 }}>
                      Deprecation and change.{' '}
                    </Box>
                    {versioning}
                  </Typography>
                )}
              </Row>
            )}
            {docs && (docs.short || docs.full) && (
              <Row label="Full reference">
                <Stack spacing={0.5}>
                  {docs.short && <Link href={docs.short} target="_blank" rel="noreferrer noopener">The API guide — the short version</Link>}
                  {docs.full && <Link href={docs.full} target="_blank" rel="noreferrer noopener">llms-full.txt — everything</Link>}
                </Stack>
              </Row>
            )}
          </Box>
        )}
      </CardContent>
    </Card>
  );
}

UsingTokenCard.propTypes = {
  manifest: PropTypes.object,
  failed: PropTypes.bool,
  onRetry: PropTypes.func,
};
