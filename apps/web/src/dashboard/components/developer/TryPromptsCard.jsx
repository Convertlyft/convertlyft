import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { GUIDE_URL, PROMPTS, promptText } from './try-prompts';

function Row({ prompt, workspace }) {
  const [copied, setCopied] = React.useState(null);
  const text = promptText(prompt, workspace);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => { setCopied('ok'); setTimeout(() => setCopied(null), 1600); },
      () => setCopied('failed'),
    );
    if (!navigator.clipboard) setCopied('failed');
  };
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{text}</Typography>
        {prompt.paid ? <Chip size="small" color="warning" variant="outlined" label="Counts toward your plan · needs seo:write" sx={{ mt: 0.5 }} /> : null}
      </Box>
      <Button size="small" variant="outlined" onClick={copy} aria-label={`Copy prompt: ${text}`} sx={{ minHeight: 44, minWidth: 44, width: { xs: '100%', sm: 'auto' } }}>
        Copy
      </Button>
      <Box component="span" role="status" aria-live="polite" sx={{ fontSize: 13, minWidth: { sm: 90 } }}>
        {copied === 'ok' ? 'Copied.' : copied === 'failed' ? 'Couldn’t copy — select the text instead.' : ''}
      </Box>
    </Stack>
  );
}
Row.propTypes = { prompt: PropTypes.object.isRequired, workspace: PropTypes.string };

/** Paste-ready prompts for an assistant that is already connected to Convertlyft. */
export default function TryPromptsCard({ wsName, noToken }) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="try-prompts-h" sx={{ p: 2, mt: 2 }}>
      <Typography id="try-prompts-h" component="h3" variant="h6" sx={{ mb: 0.5 }}>Try these prompts</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
        Connect the MCP first (
        <Link href={GUIDE_URL} target="_blank" rel="noopener" aria-label="Setup guide, opens in a new tab">setup guide ↗</Link>
        ), then paste one of these.
      </Typography>
      {noToken ? <Typography variant="body2" sx={{ mb: 1.5 }}>Make a token above first.</Typography> : null}
      <Stack spacing={1.5}>
        {PROMPTS.map((p) => <Row key={p.tool} prompt={p} workspace={wsName} />)}
      </Stack>
    </Card>
  );
}
TryPromptsCard.propTypes = { wsName: PropTypes.string, noToken: PropTypes.bool };
