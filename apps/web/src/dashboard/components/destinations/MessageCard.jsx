import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { MONO } from '../Copyable';
import { contractFields, neverSent } from '../../internals/destinations-logic';

const Chevron = ({ open }) => (
  <ExpandMoreRoundedIcon
    aria-hidden
    fontSize="small"
    sx={{ transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform 120ms', color: 'text.secondary' }}
  />
);
Chevron.propTypes = { open: PropTypes.bool };

/**
 * WHAT A MESSAGE LOOKS LIKE — last on the page and collapsed (app audit 2026-09-30).
 * Open, it shows the example message exactly as the server writes it
 * (`contract.sample_message`, from `messageFor`), what a message never contains with
 * each reason one press away, and, for a developer, the fields and the raw JSON.
 * The schema link is not shown: it answered 404 when this was built.
 */
const MessageCard = React.forwardRef(function MessageCard({ contract, open, onToggle }, ref) {
  const [why, setWhy] = React.useState(-1);
  const [dev, setDev] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const message = contract?.sample_message;
  const json = contract?.sample ? JSON.stringify(contract.sample, null, 2) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Card ref={ref} variant="outlined" component="section" aria-label="What a message looks like">
      <ButtonBase
        aria-expanded={open}
        aria-controls="message-body"
        onClick={onToggle}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: 1, p: 0, borderRadius: 1, textAlign: 'left' }}
      >
        <Chevron open={open} />
        <Typography component="span" variant="subtitle1">
          What a message looks like
          <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
            {' '}— an example, and what we never put in one
          </Typography>
        </Typography>
      </ButtonBase>
      {open && (
        <Box id="message-body" sx={{ pt: 2 }}>
          {message && (
            <Box component="article" aria-label="Example message" sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1, maxWidth: 720 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, mb: 1 }}>{message.text}</Typography>
              {message.lines.map((line, i) => (
                <Typography key={line} variant="body2" sx={{ mb: 0.75, color: i === 0 ? 'text.secondary' : 'text.primary' }}>
                  {line}
                </Typography>
              ))}
              <Typography variant="body2" sx={{ textDecoration: 'underline', color: 'primary.main' }}>Open in Convertlyft</Typography>
            </Box>
          )}
          {neverSent(contract).length > 0 && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="body2">A message never contains:</Typography>
              <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                {neverSent(contract).map((n, i) => (
                  <Typography component="li" variant="body2" key={n.name} sx={{ py: 0.25 }}>
                    {n.name}{' '}
                    <Link component="button" type="button" variant="body2" aria-expanded={why === i} onClick={() => setWhy(why === i ? -1 : i)}>
                      {why === i ? 'Hide why' : 'Why'}
                    </Link>
                    {why === i && (
                      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25 }}>{n.why}</Typography>
                    )}
                  </Typography>
                ))}
              </Box>
            </Box>
          )}
          {contract && (
            <Box sx={{ mt: 2 }}>
              <ButtonBase aria-expanded={dev} onClick={() => setDev(!dev)} sx={{ gap: 0.75, borderRadius: 1, py: 0.5 }}>
                <Chevron open={dev} />
                <Typography component="span" variant="body2">
                  For developers: the exact format (version {contract.version})
                </Typography>
              </ButtonBase>
              {dev && (
                <Box sx={{ mt: 1 }}>
                  <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', md: '140px 1fr' }, columnGap: 2, rowGap: 0.5 }}>
                    {contractFields(contract).map((f) => (
                      <React.Fragment key={f.name}>
                        <Typography component="dt" variant="body2" sx={{ ...MONO, fontSize: 13 }}>{f.name}</Typography>
                        <Typography component="dd" variant="body2" sx={{ m: 0, color: 'text.secondary', mb: { xs: 1, md: 0 } }}>{f.what}</Typography>
                      </React.Fragment>
                    ))}
                  </Box>
                  <Button size="small" variant="outlined" startIcon={<ContentCopyRoundedIcon />} onClick={copy} sx={{ mt: 1.5 }}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                  <Box
                    component="pre"
                    tabIndex={0}
                    aria-label="The example message as JSON"
                    sx={{ mt: 1, mb: 0, mx: 0, p: 1.5, maxHeight: 360, overflow: 'auto', bgcolor: 'action.hover', borderRadius: 1, ...MONO }}
                  >
                    {json}
                  </Box>
                </Box>
              )}
            </Box>
          )}
        </Box>
      )}
    </Card>
  );
});

MessageCard.propTypes = { contract: PropTypes.object, onToggle: PropTypes.func.isRequired, open: PropTypes.bool };

export default MessageCard;
