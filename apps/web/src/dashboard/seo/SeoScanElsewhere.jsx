import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import { CreateWorkspaceDialog } from '../components/SelectContent';

/**
 * What the room does with `other_site`. The person's own workspace for that
 * site is opened and the claim runs again there, under that workspace's own
 * role check, the scan id kept in storage for it. With no such workspace, the
 * answer is this prompt's props (or null). Either way the id comes off the
 * address: a `?scan=` left there would re-run this on every visit.
 */
export function followOtherSite(body, { ws, scanId, onWsChange }) {
  const opening = Boolean(body.workspaceId && body.workspaceId !== ws && onWsChange);
  try {
    if (opening) window.localStorage.setItem('cvl_scan_id', scanId);
    const here = new URL(window.location.href);
    here.searchParams.delete('scan');
    window.history.replaceState(window.history.state, '', here);
  } catch { /* private mode */ }
  if (opening) {
    onWsChange(body.workspaceId);
    return null;
  }
  return body.site ? { scanId, site: body.site } : null;
}

/**
 * S34 FIX — A FREE SCAN OF A SITE THIS PERSON HAS NO WORKSPACE FOR.
 *
 * `claim-scan` no longer copies a scan into a workspace of another site
 * (seo-claim-site.mjs), so the scan they watched is not in this room. It is
 * said here, once, with the app's own way to add a site: the switcher's
 * "Create workspace" dialog, given the scanned address. When that workspace
 * is created the scan id is kept, so the room claims it there on first open.
 * The Early-access one-site limit refuses in the dialog, in its own words.
 */
export default function SeoScanElsewhere({ scanId, site, onClose }) {
  const [adding, setAdding] = React.useState(false);
  const keepScan = () => {
    try { window.localStorage.setItem('cvl_scan_id', scanId); } catch { /* private mode */ }
  };
  return (
    <>
      <Alert
        severity="info"
        sx={{ mt: 1 }}
        onClose={onClose}
        action={<Button color="inherit" size="small" onClick={() => setAdding(true)}>Add {site}</Button>}
      >
        You scanned {site}. Add it as a site? This workspace is for another site, so the scan was not added here.
      </Alert>
      <CreateWorkspaceDialog open={adding} onClose={() => setAdding(false)} site={site} onCreated={keepScan} />
    </>
  );
}

SeoScanElsewhere.propTypes = {
  onClose: PropTypes.func.isRequired,
  scanId: PropTypes.string.isRequired,
  site: PropTypes.string.isRequired,
};
