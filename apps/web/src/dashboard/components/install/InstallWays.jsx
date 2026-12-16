import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import Grid from '@mui/material/Grid';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { SEVERITIES } from '../../internals/severity';
import { detectedPlatform, orderBecause } from '../../internals/install-logic';
import {
  CONNECT_FIRST,
  INSTALL_DEVELOPER_CLOSING,
  NOT_NEEDED,
  TO_ACCOUNTS,
  WAYS,
  otherWays,
  pullRequestTile,
  waysOpen,
} from '../../internals/install-ways';
import { developerMailto, developerMessage } from '../../internals/wizard-logic';
import { CopyButton } from './InstallCode';

// "OTHER WAYS TO ADD IT" — one card under the line, in the server's order;
// closed while the site is sending, open while it is not. 3 tiles at 900 px,
// a flat list on a phone. A way the server put ahead of pasting leads above the
// line instead (InstallLead). The builder paragraph is behind "Show it", in a
// scroll box with normal word breaks (app audit 2026-09-30).

const TILE = {
  display: 'flex',
  flexDirection: 'column',
  gap: 0.5,
  height: '100%',
  p: { xs: '16px 0 0', sm: 2 },
  borderStyle: 'solid',
  borderColor: 'divider',
  borderWidth: { xs: '1px 0 0 0', sm: '1px' },
  borderRadius: { xs: 0, sm: 1 },
};
const ACTS = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 'auto', pt: 1.5, '& > .MuiButton-root': { width: { xs: '100%', sm: 'auto' } } };

const caption = (text) => (
  <Typography variant="caption" sx={{ color: 'text.secondary', flexBasis: '100%' }}>{text}</Typography>
);

function PullRequestActs({ tag, detect, push, pushing, onPush, onNavigate }) {
  if (!tag && !detect) return null;
  const toConnections = (
    <Link component="button" type="button" variant="body2" onClick={() => onNavigate?.('channels')}>{TO_ACCOUNTS}</Link>
  );
  const state = pullRequestTile(tag, detect);
  if (state === 'not_needed') return caption(NOT_NEEDED);
  if (state === 'connect') return <>{caption(CONNECT_FIRST)}{toConnections}</>;
  return (
    <>
      <Button size="small" variant="outlined" disabled={pushing} onClick={onPush}>
        {pushing ? 'Opening…' : 'Open the draft pull request'}
      </Button>
      {push && (
        <Typography variant="body2" sx={{ flexBasis: '100%', color: push.severity ? SEVERITIES[push.severity].ink : 'text.primary' }}>
          {push.text}{' '}
          {push.url && <Link href={push.url} target="_blank" rel="noreferrer">See it on GitHub</Link>}
        </Typography>
      )}
      {push?.connections && toConnections}
    </>
  );
}

PullRequestActs.propTypes = {
  detect: PropTypes.object, onNavigate: PropTypes.func, onPush: PropTypes.func, push: PropTypes.object, pushing: PropTypes.bool, tag: PropTypes.object,
};

function Paragraph({ text }) {
  return (
    <Box>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>The paragraph, exactly as it is copied</Typography>
      <Box
        tabIndex={0}
        data-verbatim=""
        sx={{
          maxHeight: { xs: 320, sm: 240 },
          overflow: 'auto',
          mt: 0.75,
          p: 1.5,
          borderRadius: 1,
          bgcolor: 'action.hover',
          fontSize: 13,
          lineHeight: 1.55,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'break-word',
          color: 'text.primary',
        }}
      >
        {text}
      </Box>
    </Box>
  );
}

Paragraph.propTypes = { text: PropTypes.string };

function Tile({ id, lead = false, paraOpen, onPara, ...ctx }) {
  const { tag, detect } = ctx;
  const off = !tag && !detect;
  const prompt = detect?.ai_builder_prompt ?? tag?.ai_builder_prompt ?? null;
  const message = developerMessage({
    snippet: tag?.snippet ?? detect?.snippet ?? null,
    siteUrl: tag?.site_url ?? null,
    detect,
    pixel: tag?.shopify_pixel,
    closing: INSTALL_DEVELOPER_CLOSING,
  });
  const because = lead && detectedPlatform(detect) ? orderBecause(detect) : null;
  return (
    <Box sx={lead ? { display: 'flex', flexDirection: 'column', gap: 0.5 } : TILE}>
      <Typography component="h4" variant="body2" sx={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        {WAYS[id].title}
        {lead && <Chip size="small" label="Best for this site" />}
      </Typography>
      {because && <Typography variant="caption" sx={{ color: 'text.secondary' }}>{because}</Typography>}
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{WAYS[id].what}</Typography>
      <Box sx={ACTS}>
        {id === 'ai-builder' && (
          <>
            <CopyButton text={prompt} label="Copy the paragraph" />
            <Button size="small" variant="text" disabled={off || !prompt} aria-expanded={paraOpen} onClick={onPara}>
              {paraOpen ? 'Hide it' : 'Show it'}
            </Button>
          </>
        )}
        {id === 'developer' && (
          <>
            <CopyButton text={message} label="Copy the message" />
            <Button size="small" variant="text" disabled={!message} href={message ? developerMailto(message) : undefined}>
              Open it in my email
            </Button>
          </>
        )}
        {id === 'pull-request' && <PullRequestActs {...ctx} />}
      </Box>
      {lead && id === 'ai-builder' && paraOpen && prompt && <Box sx={{ mt: 1.5 }}><Paragraph text={prompt} /></Box>}
    </Box>
  );
}

Tile.propTypes = { id: PropTypes.string, lead: PropTypes.bool, onPara: PropTypes.func, paraOpen: PropTypes.bool };

/** The way the server put ahead of pasting, above the line. */
export function InstallLead({ id, ...ctx }) {
  const [para, setPara] = React.useState(false);
  return (
    <Card component="section" aria-label={WAYS[id].title} variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Tile id={id} lead paraOpen={para} onPara={() => setPara((v) => !v)} {...ctx} />
    </Card>
  );
}

InstallLead.propTypes = { id: PropTypes.string };

export default function InstallWays({ verdict, ...ctx }) {
  const { ids } = otherWays(ctx.detect);
  const [override, setOverride] = React.useState(null);
  const [para, setPara] = React.useState(false);
  const open = override ?? waysOpen(verdict);
  const at = ids.indexOf('ai-builder');
  const prompt = ctx.detect?.ai_builder_prompt ?? ctx.tag?.ai_builder_prompt ?? null;
  return (
    <Card component="section" aria-label="Other ways to add it" variant="outlined" sx={{ p: 0 }}>
      <Box
        component="button"
        type="button"
        aria-expanded={open}
        onClick={() => setOverride(!open)}
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1.5,
          width: '100%',
          px: { xs: 2, sm: 2.5 },
          py: 2,
          border: 0,
          bgcolor: 'transparent',
          color: 'text.primary',
          cursor: 'pointer',
          textAlign: 'left',
          borderRadius: 1,
          font: 'inherit',
          '&:hover': { bgcolor: 'action.hover' },
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '-2px' },
        }}
      >
        <Typography variant="subtitle2" component="span">Other ways to add it</Typography>
        <ExpandMoreRoundedIcon
          aria-hidden="true"
          sx={{ fontSize: 22, color: 'text.secondary', transition: 'transform 150ms', transform: open ? 'rotate(180deg)' : 'none' }}
        />
      </Box>
      <Collapse in={open} unmountOnExit>
        <Box sx={{ px: { xs: 2, sm: 2.5 }, pb: { xs: 2, sm: 2.5 } }}>
          <Grid container spacing={2}>
            {ids.map((id, i) => (
              <Grid key={id} size={{ xs: 12, md: 4 }} sx={{ order: { xs: 2 * i + 1, md: 0 } }}>
                <Tile id={id} paraOpen={para} onPara={() => setPara((v) => !v)} {...ctx} />
              </Grid>
            ))}
            {at >= 0 && para && prompt && (
              <Grid size={12} sx={{ order: { xs: 2 * at + 2, md: 0 } }}>
                <Paragraph text={prompt} />
              </Grid>
            )}
          </Grid>
        </Box>
      </Collapse>
    </Card>
  );
}

InstallWays.propTypes = {
  detect: PropTypes.object,
  onNavigate: PropTypes.func,
  onPush: PropTypes.func,
  push: PropTypes.object,
  pushing: PropTypes.bool,
  tag: PropTypes.object,
  verdict: PropTypes.string,
};
