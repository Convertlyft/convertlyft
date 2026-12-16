import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import Link from '@mui/material/Link';
import ApiAccessCard from './ApiAccessCard';
import { GUIDE_URL } from './developer/try-prompts';

// THE DEVELOPER SURFACE — one page, and the only place the API and MCP console
// is mounted.
//
// WHY IT EXISTS. The console used to be mounted twice: once at the bottom of
// Connections and once in the middle of Settings. Two copies of the same
// three-tab console, on two pages, with no way to tell which was authoritative
// — and on Connections it sat OUTSIDE that page's `{data && …}` guard, so a
// workspace whose connection list failed to load still rendered a full
// developer console under an otherwise empty page.
//
// WHY A PAGE RATHER THAN A THIRD MOUNT. Connections is a page a non-technical
// owner opens to plug in GitHub and Google. Minting a credential and reading an
// endpoint table is a different job for a different reader, and mixing them is
// what made that page read as three pages stapled together. A separate route
// with its own sidebar entry is the smallest structure that gives each one a
// home, and it is what Linear, Sentry and PostHog all do — the API reference is
// never inside the integrations page.
//
// The label says "Developer" on purpose. An owner who does not write code
// should be able to tell from the sidebar that this page is not for them,
// rather than finding that out three cards into Connections.

//
// THE REDESIGN (app audit 2026-09-30, 06-follow-up/developer): a 960px column
// left at the page gutter — the scope sentences ran about 1,100px wide across
// the old 1700px card — and a one-line intro that says what a token can do,
// including change things, and what the one part of this page for an owner who
// does not write code is: the list, and Revoke.

export default function DeveloperGrid({ ws, wsName }) {
  return (
    // As wide as the header row, like every other room (tests/page-width.test.ts).
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
        Developer — {wsName}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
        Tokens let a script or an AI assistant read this workspace, and change it only where a scope
        that writes is ticked. If you do not write code, the one thing here for you is the list
        below: revoke any token you do not recognise.{' '}
        <Link href={GUIDE_URL} target="_blank" rel="noopener" aria-label="Full setup guide, opens in a new tab">Full setup guide ↗</Link>
      </Typography>
      <ApiAccessCard ws={ws} wsName={wsName} />
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

DeveloperGrid.propTypes = { ws: PropTypes.string, wsName: PropTypes.string };
