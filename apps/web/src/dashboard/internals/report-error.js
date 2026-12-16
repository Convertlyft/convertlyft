// Dashboard errors go to Sentry (MVP launch D10). This is the dashboard app
// only — the tag that runs on customers' sites and the marketing pages carry
// none of this.
//
// ponytail: no SDK. The envelope builder is the one the server uses
// (packages/db/src/server-errors), so both halves send one shape. The ceiling:
// stacks arrive minified, because no source maps are uploaded. Adopt
// @sentry/react with source maps when a minified stack has cost someone a fix.
import { normalizeError, sentryEnvelope } from '../../../../../packages/db/src/server-errors';

const buildDsn = () => import.meta.env?.VITE_SENTRY_DSN ?? '';

/** Post one error. Never throws, never rejects. */
export async function reportError(error, { dsn = buildDsn(), fetchImpl = fetch } = {}) {
  try {
    if (!dsn) return;
    const envelope = sentryEnvelope(dsn, normalizeError('dashboard', error, 'handled'));
    if (!envelope) return;
    await fetchImpl(envelope.url, { method: 'POST', body: envelope.body, keepalive: true });
  } catch {
    /* a reporter that can fail is a second fault on top of the first */
  }
}

let installed = false;

/** Window-level capture. One install per page; a no-op without a DSN. */
export function installErrorReporting({ dsn = buildDsn(), target = window } = {}) {
  if (installed || !dsn) return;
  installed = true;
  target.addEventListener('error', (event) => reportError(event.error ?? event.message, { dsn }));
  target.addEventListener('unhandledrejection', (event) => reportError(event.reason, { dsn }));
}
