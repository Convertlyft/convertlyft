import * as React from 'react';
import PropTypes from 'prop-types';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import { seoAction } from '../../../seoApi';
import { showToast } from '../../../../internals/undoToasts';
import SeoCustomRules from '../../../SeoCustomRules';
import SeoSiteAccess from '../../../SeoSiteAccess';
import SeoListCrawl from '../../../SeoListCrawl';
import SeoScanElsewhere, { followOtherSite } from '../../../SeoScanElsewhere';

/**
 * One claim per scan id per page load (master red 0339bf831: e2e seo-shell-03 showed the note twice). `?scan=` stays in
 * the address, and the effect below runs again whenever its props change or the room mounts again, so a claim that had
 * already answered was sent a second time and its note shown again. Every run now awaits the one request, and its
 * note and refresh happen once. A run that is cleaned up before the answer (React's dev double run) leaves them to the
 * next one. Keyed by workspace AND scan (a switch with `?scan=` still in the address claims there, never reusing another
 * workspace's answer); a claim that failed (offline, or not 2xx) is dropped, so the next run asks again.
 */
const claims = new Map();
/** The other-site prompt this page load opened, kept past a remount of the room: its answer took `?scan=` off the
 *  address, so a room mounted again could not ask for it (master red 2d13453f8, e2e seo-shell-04). Null once closed. */
let openElsewhere = null;
/** Takes `?scan=` off the address (as followOtherSite does), keeping the history entry's state. */
const dropScanFromAddress = () => {
  try {
    const here = new URL(window.location.href);
    here.searchParams.delete('scan');
    window.history.replaceState(window.history.state, '', here);
  } catch { /* private mode */ }
};

/**
 * Kept from the old Site audit (unchanged behaviour), so the rebuild loses no
 * feature: the free-scan hand-off from the marketing site (claimed once into
 * this workspace, or the "scanned another site" choice), and the crawl
 * settings drawer (custom rules, crawler login, list crawl).
 */
export function ScanClaim({ ws, onWsChange = null, onClaimed, toast }) {
  const [elsewhere, setElsewhere] = React.useState(() => openElsewhere);
  React.useEffect(() => {
    // No clearing the other-site prompt here: its answer takes `?scan=` off the address, so a later run (new props)
    // finds no scan id and would leave it closed for good (master red 2d13453f8, e2e seo-shell-04). It closes itself.
    if (!ws) return undefined;
    let scanId = '';
    let fromAddress = false;
    try {
      const inAddress = new URLSearchParams(window.location.search).get('scan');
      fromAddress = Boolean(inAddress);
      scanId = inAddress || window.localStorage.getItem('cvl_scan_id') || '';
    } catch { scanId = ''; }
    if (!scanId) return undefined;
    try { window.localStorage.removeItem('cvl_scan_id'); } catch { /* private window */ }
    // CVL-603: the free page's "Marked fixed by you" ticks (the toggle left the page 5 Nov; a browser may still hold older ones), carried with the claim; CVL-713: one
    // claim per page load, its answer shared by every render.
    const tickKey = `cvl_scan_fixed:${scanId}`;
    let ticked = [];
    try { const t = JSON.parse(window.localStorage.getItem(tickKey) || '[]'); if (Array.isArray(t)) ticked = t; } catch { ticked = []; }
    const key = `${ws}:${scanId}`;
    if (!claims.has(key)) claims.set(key, { answer: seoAction('claim-scan', ws, ticked.length ? { scan_id: scanId, marked_fixed: ticked } : { scan_id: scanId }), shown: false });
    const claim = claims.get(key);
    // A failed claim is dropped, and a stored scan id put back, so the next run asks again.
    const forget = () => {
      if (claims.get(key) === claim) claims.delete(key);
      if (!fromAddress) {
        try { window.localStorage.setItem('cvl_scan_id', scanId); } catch { /* private window */ }
      }
    };
    let cancelled = false;
    (async () => {
      let status;
      let body;
      try {
        ({ status, body } = await claim.answer);
      } catch {
        forget();
        return;
      }
      if (status >= 200 && status < 300 && (body?.status === 'claimed' || body?.status === 'already_claimed')) {
        try { window.localStorage.removeItem(tickKey); } catch { /* private window */ }
      }
      if (status < 200 || status >= 300) forget();
      if (cancelled || status < 200 || status >= 300) return;
      // A 2xx is the server's last word on this scan, so it leaves the address: a later run in another workspace claims
      // nothing more (#2046 review: that workspace's other_site answer sent the person back). other_site's own
      // followOtherSite does the same, and may keep the id for the workspace it opens.
      if (body?.status !== 'other_site') dropScanFromAddress();
      if (body?.status === 'not_found' || body?.status === 'refused') return;
      if (body?.status === 'other_site') {
        openElsewhere = followOtherSite(body, { ws, scanId, onWsChange });
        setElsewhere(openElsewhere);
        return;
      }
      if (claim.shown) return;
      claim.shown = true;
      if (body?.note) toast?.(body.note);
      // CVL-872 S4c (owner copy line 11): the claim that started the site's first free crawl (once per workspace), with
      // nothing from the site yet, shows the tag step once.
      if (body?.crawlStarted && body?.tagless) showToast({ message: 'Next step: add the tag to your site to see who visits and where they leave.', action: { label: 'Add the tag', run: () => { window.location.hash = `#/setup?ws=${encodeURIComponent(ws)}`; } }, long: true, scope: 'seo' });
      onClaimed?.();
    })();
    return () => { cancelled = true; };
  }, [ws, onWsChange, onClaimed, toast]);
  const close = () => {
    openElsewhere = null;
    setElsewhere(null);
  };
  return elsewhere ? <SeoScanElsewhere {...elsewhere} onClose={close} /> : null;
}
ScanClaim.propTypes = { ws: PropTypes.string, onWsChange: PropTypes.func, onClaimed: PropTypes.func, toast: PropTypes.func };

export function CrawlSettings({ ws, open, onClose, site = null, crawling = false, onStarted, pagesLeft = null }) {
  return (
    <Drawer anchor="right" open={open} onClose={onClose} slotProps={{ paper: { sx: { width: { xs: '100%', sm: 560 }, maxWidth: '100%' } } }}>
      <Stack spacing={2} sx={{ p: 2 }} role="region" aria-label="Crawl settings">
        <Stack direction="row" sx={{ alignItems: 'center' }}>
          <Typography variant="h6" component="h2" sx={{ flexGrow: 1 }}>Crawl settings</Typography>
          <IconButton aria-label="Close crawl settings" onClick={onClose}><CloseIcon /></IconButton>
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>What the next crawl sends. Nothing here starts a crawl, except a list crawl from its own button.</Typography>
        <SeoCustomRules ws={ws} />
        <SeoSiteAccess ws={ws} />
        <SeoListCrawl ws={ws} site={site} crawling={crawling} pagesLeft={pagesLeft} onStarted={() => { onClose(); onStarted?.(); }} />
      </Stack>
    </Drawer>
  );
}
CrawlSettings.propTypes = { ws: PropTypes.string.isRequired, open: PropTypes.bool, onClose: PropTypes.func, site: PropTypes.string, crawling: PropTypes.bool, onStarted: PropTypes.func, pagesLeft: PropTypes.number };
