import * as React from 'react';
import Alert from '@mui/material/Alert';
import Link from '@mui/material/Link';
import { CHROME_EXTENSION as W, CHROME_EXTENSION_LISTING } from '../../../../../packages/db/src/owner-words';

/** Once closed, the hint stays closed in this browser. */
export const CHROME_EXTENSION_HINT_DISMISSED = 'cvl-chrome-extension-hint-dismissed';

const stored = () => { try { return localStorage.getItem(CHROME_EXTENSION_HINT_DISMISSED) === '1'; } catch { return false; } };
const store = () => { try { localStorage.setItem(CHROME_EXTENSION_HINT_DISMISSED, '1'); } catch { /* blocked: shows again next time */ } };

/** CVL-906: Site audit's one hint about our Chrome extension. Closed once, it stays closed in this browser (KeepOutBanner's way). */
export default function ChromeExtensionHint() {
  const [dismissed, setDismissed] = React.useState(stored);
  if (dismissed) return null;
  return (
    <Alert severity="info" sx={{ mb: 2 }} onClose={() => { store(); setDismissed(true); }}>
      {W.hint}{' '}
      <Link href={CHROME_EXTENSION_LISTING} target="_blank" rel="noopener noreferrer">{W.install}</Link>
    </Alert>
  );
}
