import { getTransactionalEmailProvider } from '../../../packages/db/src/transactional-email.ts';
import type { EnvMap } from './config.ts';
import type { TransportDeps } from './destination-transports.ts';

/**
 * The Destinations email sender: the transactional provider, tagged `destinations` in the email log.
 * ABSENT (undefined) when no provider key is configured, so the email transport keeps saying email is
 * not set up and `capability.email.available` stays false. The provider reads `RESEND_API_KEY` from
 * `process.env` at send time; on the connect-server (Vercel) and the watch-sweep (Railway) it is the
 * same variable.
 */
export function destinationEmailSender(_env?: EnvMap): TransportDeps['sendEmail'] {
  // process.env alone: that is the only place the provider reads, so a key held elsewhere would claim "available" and fail every send.
  if (!process.env.RESEND_API_KEY) return undefined;
  return async (message) => {
    const result = await getTransactionalEmailProvider().send({ ...message, log: { lane: 'destinations' } });
    return result.ok ? { ok: true, id: result.id } : { ok: false, error: result.error };
  };
}
