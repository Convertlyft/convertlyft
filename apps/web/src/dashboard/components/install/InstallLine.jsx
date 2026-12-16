import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { detectedPlatform, orderBecause, shopifyPastes } from '../../internals/install-logic';
import { SHOPIFY_APP } from '../../../../../../packages/db/src/owner-words';
import { LINE_HOW, LINE_STEPS, lineEmphasis } from '../../internals/install-page';
import { otherWays } from '../../internals/install-ways';
import { CodeBlock } from './InstallCode';

// "THE LINE FOR THIS SITE" — printed once, with Copy attached. On a first day
// the instruction becomes three numbered steps and Copy is the page's main
// button; on a sending site it is outlined. A Shopify store gets its two pastes
// here, the line still printed once (app audit 2026-09-30).

const CARD = { p: { xs: 2, sm: 2.5 } };

/** A step's number in its ring — the Install page's steps and the setup wizard's (SetupWays.jsx) draw the same one. */
export function StepNumber({ n }) {
  return (
    <Box
      aria-hidden="true"
      sx={(t) => ({
        flexShrink: 0,
        display: 'grid',
        placeItems: 'center',
        width: 22,
        height: 22,
        mt: '-1px',
        borderRadius: '50%',
        border: '1px solid',
        borderColor: 'divider',
        fontFamily: t.typography.fontFamilyMono,
        fontSize: 11,
        fontWeight: 600,
        color: 'text.secondary',
      })}
    >
      {n}
    </Box>
  );
}

StepNumber.propTypes = { n: PropTypes.number };

function Steps() {
  return (
    <Box
      component="ol"
      sx={{ listStyle: 'none', m: 0, mt: 1.5, p: 0, display: 'grid', gap: '8px 24px', gridTemplateColumns: { md: 'repeat(3, minmax(0, 1fr))' } }}
    >
      {LINE_STEPS.map((step, i) => (
        <Box component="li" key={step} sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start' }}>
          <StepNumber n={i + 1} />
          <Typography variant="body2" component="span">{step}</Typography>
        </Box>
      ))}
    </Box>
  );
}

const KeyCaption = ({ owner }) => (
  <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>
    The key in it belongs to {owner}. Copy the whole line, unchanged — a key with a character missing looks right and
    reports nothing.
  </Typography>
);

KeyCaption.propTypes = { owner: PropTypes.string };

/** The two pastes of a Shopify store, in full: the fallback under the app, here and folded in setup (SetupWays.jsx). */
export function ShopifyPasteSteps({ pastes, owner, variant }) {
  return (
    <>
      <KeyCaption owner={owner} />
      <Typography variant="body2" sx={{ mt: 1.5 }}>{pastes.why}</Typography>
      {pastes.steps.map((step, i) => (
        <Box key={step.id} sx={{ mt: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{i + 1}. {step.title}</Typography>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{step.where}</Typography>
          {i === 0 ? (
            <CodeBlock text={step.text} variant={variant} />
          ) : (
            <CodeBlock text={step.text} wideLabel="Copy the script" collapsible />
          )}
        </Box>
      ))}
      <Typography variant="caption" sx={{ display: 'block', mt: 1.5, color: 'text.secondary' }}>{pastes.limit}</Typography>
    </>
  );
}

ShopifyPasteSteps.propTypes = { owner: PropTypes.string, pastes: PropTypes.object, variant: PropTypes.string };

export function ShopifyLine({ pastes, owner, platform, variant }) {
  return (
    <Card component="section" aria-label={SHOPIFY_APP.cardTitle} variant="outlined" sx={CARD}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography component="h3" variant="subtitle2">{SHOPIFY_APP.cardTitle}</Typography>
        <Chip size="small" label={`We recognised ${platform}`} />
      </Stack>
      {/* The listed app first (owner, 2026-11-03); the two pastes below are the fallback. */}
      <Typography variant="body2" sx={{ mt: 1.5 }}>{pastes.app.how}</Typography>
      <Button size="small" variant="contained" href={pastes.app.href} target="_blank" rel="noopener noreferrer" sx={{ mt: 1.25 }}>
        {pastes.app.title}
      </Button>
      <Typography component="h4" variant="subtitle2" sx={{ mt: 3 }}>{pastes.orPaste}</Typography>
      <ShopifyPasteSteps pastes={pastes} owner={owner} variant={variant} />
    </Card>
  );
}

ShopifyLine.propTypes = { owner: PropTypes.string, pastes: PropTypes.object, platform: PropTypes.string, variant: PropTypes.string };

export default function InstallLine({ tag, detect, verdict, pending, wsName }) {
  const owner = tag?.workspace_name ?? wsName ?? 'this site';
  const variant = lineEmphasis(verdict);
  const platform = detectedPlatform(detect);
  const pastes = shopifyPastes(tag, detect);
  if (pastes) return <ShopifyLine pastes={pastes} owner={owner} platform={platform ?? 'Shopify'} variant={variant} />;

  // While the tag read is in flight the card waits for it rather than drawing
  // the line from detect and then turning into the Shopify card under the
  // owner's cursor. Detect's copy of the line is the fallback for a failed read.
  const text = tag?.snippet ?? (pending ? null : detect?.snippet ?? null);
  // The server's reason is about pasting only when pasting leads and it
  // recognised the platform; "we could not tell" is not something to act on.
  const because = !pending && platform && otherWays(detect).lead === null ? orderBecause(detect) : null;
  return (
    <Card component="section" aria-label="The line for this site" variant="outlined" sx={CARD}>
      <Typography component="h3" variant="subtitle2">The line for this site</Typography>
      <KeyCaption owner={owner} />
      {verdict === 'never' ? <Steps /> : <Typography variant="body2" sx={{ mt: 1.5 }}>{LINE_HOW}</Typography>}
      {because && (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>{because}</Typography>
      )}
      <CodeBlock text={text} variant={variant} pending={pending} />
    </Card>
  );
}

InstallLine.propTypes = {
  detect: PropTypes.object,
  pending: PropTypes.bool,
  tag: PropTypes.object,
  verdict: PropTypes.string,
  wsName: PropTypes.string,
};
