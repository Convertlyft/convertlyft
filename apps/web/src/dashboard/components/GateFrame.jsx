import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ConvertlyftIcon } from '../internals/components/CustomIcons';

// THE ONE FRAME EVERY GATE SCREEN USES (app audit 2026-09-30, sign-in brief).
// Sign in, sign up, both "Check your email" states, forgot and set-a-new
// password, and every invite state draw inside it: the daylight photo panel at
// md and up (hidden below), one 400px column, the wordmark once. The reset and
// invite pages used to carry two other layouts and their own copies of the
// logo block, so they read as a different product.
//
// THE GATE IS LIGHT (GateScreen.jsx, owner 2026-10-14). The photo is the same
// image in both; its fallback fill is the inset token, so a dark page never
// flashes a light block while the image loads.

// Vite's base is /app/ in the shipped build and / in dev — public/ follows it.
const PANEL_IMAGE = `${import.meta.env.BASE_URL}sign-in.webp`;

/**
 * The one filled button on a gate screen. Its text is primary.contrastText:
 * white in light, hsl(220,30%,7%) in dark = 5.64:1 on the dark blue. The
 * theme's contained button hard-codes white (inputs.jsx), which is 3.38:1 in
 * dark — owner question Q5 in the sign-in brief; scoped to the gate here so the
 * dashboard's buttons are untouched until it is answered.
 */
export const ctaSx = (theme) => ({
  color: (theme.vars || theme).palette.primary.contrastText,
  ...theme.applyStyles('dark', {
    '&:hover': { backgroundColor: (theme.vars || theme).palette.primary.light },
  }),
});

/** At md and up (MUI's 900px). At phone width nothing takes focus, so the keyboard never covers the doors. */
export const isWide = () => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 900px)').matches === true;

/** Put the cursor in `id` on a wide screen. */
export function focusIfWide(id) {
  if (id && isWide()) document.getElementById(id)?.focus({ preventScroll: true });
}

/** Each screen names itself in the browser tab, and gives the old title back when it goes. */
export function useGateTitle(title) {
  React.useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}

export default function GateFrame({ signedInAs, onSignOut, children }) {
  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(0, 1fr)' },
        bgcolor: 'background.default',
      }}
    >
      <Box component="aside" sx={{ display: { xs: 'none', md: 'block' }, p: 2 }}>
        <Box
          role="img"
          aria-label="Layered panes of frosted glass in daylight with one green line rising across them"
          sx={{
            position: 'sticky',
            top: 16,
            height: 'calc(100vh - 32px)',
            minHeight: 520,
            borderRadius: 3,
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'flex-end',
            p: 4,
            bgcolor: 'background.inset',
            backgroundImage: `url(${PANEL_IMAGE})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            '&::before': {
              content: '""',
              position: 'absolute',
              inset: 0,
              background: 'linear-gradient(to top, rgba(18, 23, 33, 0.55), rgba(18, 23, 33, 0) 45%)',
            },
          }}
        >
          {/* White on the photo's own dark gradient in both schemes. */}
          <Typography sx={{ position: 'relative', color: '#fff', fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.2 }}>
            Measure. Find. Ship.
          </Typography>
        </Box>
      </Box>

      <Box
        component="main"
        sx={{
          display: 'flex',
          alignItems: { xs: 'flex-start', md: 'center' },
          justifyContent: 'center',
          px: { xs: 3, md: 6 },
          py: { xs: 5, md: 6 },
        }}
      >
        {/* A long address inside a button wraps instead of pushing the column wider than a phone. */}
        <Stack spacing={3} useFlexGap sx={{ width: '100%', maxWidth: 400, '& .MuiButton-root': { overflowWrap: 'anywhere' } }}>
          {/* The way back to the site from every gate screen, signed out after
              a logout included: the logo goes home, the same mark and size as
              the marketing header (site.css .wordmark), and a plain link says so. */}
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <Link
              href="/"
              underline="none"
              color="inherit"
              aria-label="convertlyft home"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, '&::before': { display: 'none' } }}
            >
              <ConvertlyftIcon sx={{ fontSize: 22 }} />
              {/* Wordmark is all-lowercase by brand law. */}
              <Typography component="span" sx={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
                convertlyft
              </Typography>
            </Link>
            <Link href="/" variant="body2" underline="hover" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
              ← Back to site
            </Link>
          </Stack>
          {signedInAs ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', mt: -2, overflowWrap: 'anywhere' }}>
              Signed in as {signedInAs} ·{' '}
              <Link component="button" type="button" variant="caption" onClick={onSignOut} sx={{ verticalAlign: 'baseline' }}>
                Sign out
              </Link>
            </Typography>
          ) : null}
          {children}
        </Stack>
      </Box>
    </Box>
  );
}

GateFrame.propTypes = {
  children: PropTypes.node,
  onSignOut: PropTypes.func,
  /** The signed-in address, on the invite states someone reaches signed in. */
  signedInAs: PropTypes.string,
};

/** The h1 (MUI h4, 650) and an optional lede; extra lines ride as children. */
export function GateHeading({ title, lede, loose, children }) {
  return (
    <Stack spacing={loose ? 1.5 : 1}>
      <Typography
        variant="h4"
        component="h1"
        sx={{ fontWeight: 650, letterSpacing: '-0.02em', overflowWrap: 'break-word', fontVariantNumeric: 'normal' }}
      >
        {title}
      </Typography>
      {lede ? (
        <Typography variant="body1" sx={{ color: 'text.secondary' }}>
          {lede}
        </Typography>
      ) : null}
      {children}
    </Stack>
  );
}

GateHeading.propTypes = { children: PropTypes.node, lede: PropTypes.node, loose: PropTypes.bool, title: PropTypes.node.isRequired };

/** `text` with `strong` set in bold where it appears (an address inside a sentence). */
export function WithStrong({ text, strong }) {
  const at = strong ? text.indexOf(strong) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <b>{strong}</b>
      {text.slice(at + strong.length)}
    </>
  );
}

WithStrong.propTypes = { strong: PropTypes.string, text: PropTypes.string.isRequired };

/**
 * A refusal or a reason, as the theme's amber alert (MuiAlert warning). Never
 * green on the gate: a sent email or a met rule is not a win.
 */
export function Notice({ id, children }) {
  return (
    <Alert
      severity="warning"
      id={id}
      sx={{ py: 1, px: 1.75, alignItems: 'flex-start', '& .MuiAlert-icon': { fontSize: 18, mr: 1.25, py: '3px' }, '& .MuiAlert-message': { py: 0, lineHeight: 1.5, overflowWrap: 'anywhere' } }}
    >
      {children}
    </Alert>
  );
}

Notice.propTypes = { children: PropTypes.node, id: PropTypes.string };

/** The way out every sub-step ends with. */
export function GoToSignIn({ centred }) {
  return (
    <Typography variant="body2" sx={{ textAlign: centred ? 'center' : 'left' }}>
      <Link href="#/home">Go to sign in</Link>
    </Typography>
  );
}

GoToSignIn.propTypes = { centred: PropTypes.bool };

/**
 * "Check your email", for sign-up and for a reset: the address in bold, the
 * spam folder, and a resend that re-posts the same request on the spot. Sign-up
 * also offers "Change it", back to the form with the address kept. No icon and
 * no green.
 */
export function CheckEmail({ kind, address, onResend, onChange }) {
  const [resent, setResent] = React.useState(null); // null | 'busy' | 'sent' | a refusal sentence
  const resend = async (event) => {
    event.preventDefault();
    if (resent === 'busy') return;
    setResent('busy');
    const result = await onResend();
    setResent(result.ok ? 'sent' : result.message);
  };
  return (
    <GateHeading title="Check your email" loose>
      <Typography variant="body1" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
        {kind === 'signup' ? (
          <>We sent a link to <b>{address}</b>. Open it to finish creating your account.</>
        ) : (
          <>If <b>{address}</b> has an account, a reset link is on its way.</>
        )}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Nothing after a few minutes? Check spam, then{' '}
        <Link href="#" onClick={resend}>
          send it again
        </Link>
        .
        {onChange ? (
          <>
            {' '}Wrong address?{' '}
            <Link href="#/signup" onClick={onChange}>
              Change it
            </Link>
            .
          </>
        ) : null}
      </Typography>
      {resent === 'sent' ? (
        <Typography variant="body2" role="status" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          Sent again to {address}.
        </Typography>
      ) : null}
      {resent && resent !== 'sent' && resent !== 'busy' ? <Notice>{resent}</Notice> : null}
    </GateHeading>
  );
}

CheckEmail.propTypes = {
  address: PropTypes.string.isRequired,
  kind: PropTypes.oneOf(['signup', 'reset']).isRequired,
  onChange: PropTypes.func,
  /** Re-posts the request; resolves { ok, message? }. */
  onResend: PropTypes.func.isRequired,
};
