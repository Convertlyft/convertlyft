// CVL-388 S28-b — the writer's accept card (components/BriefInvitePage.jsx) on its own, because it draws in front of
// the sign-in gate and the stills dashboard has no session. ?as=<email> is who is signed in (none: signed out);
// ?card=dead|expired|down, ?accept=wrong_email|email_unconfirmed|gone|expired shape the server's answers. Demo data only.
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import AppTheme from '../../apps/web/src/shared-theme/AppTheme';
import BriefInvitePage from '../../apps/web/src/dashboard/components/BriefInvitePage';

const q = new URLSearchParams(window.location.search);
const CARD = { workspaceName: 'demo-store', keyword: 'linen bedding sets', invitedByEmail: 'owner@demo-store.example', email: 'sam@words.example', status: 'open' };
window.__writes = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, window.location.origin);
  if (url.pathname === '/connect/brief-access/invite') {
    const card = q.get('card');
    if (card === 'dead') return json({ error: 'no_such_invite' }, 404);
    if (card === 'down') return json({ error: 'unavailable' }, 503);
    return json(card === 'expired' ? { ...CARD, status: 'expired' } : CARD);
  }
  if (url.pathname === '/connect/brief-access/accept') {
    window.__writes.push({ path: url.pathname, body: init.body ?? null });
    const refused = q.get('accept');
    if (refused === 'wrong_email') return json({ error: 'wrong_email', invited_email: CARD.email }, 403);
    if (refused === 'email_unconfirmed') return json({ error: 'email_unconfirmed', message: 'Confirm your email first.' }, 403);
    if (refused === 'gone') return json({ error: 'no_such_invite' }, 404); // accepted in another tab, removed, or sent again
    if (refused === 'expired') return json({ error: 'expired' }, 410); // ran out while the card was open
    return json({ brief_id: 'demo-brief-1' });
  }
  return json({ error: 'not in the brief-invite harness' }, 404);
};
const as = q.get('as');
createRoot(document.getElementById('root')).render(
  <AppTheme forceLight>
    <CssBaseline enableColorScheme />
    <BriefInvitePage token="demo-writer-token" session={as ? { email: as } : null}
      onSignOut={() => { window.__signedOut = true; }} onOpen={(id) => { window.__opened = id; }} />
  </AppTheme>,
);
