import { renderTwoStepResetEmail } from './security-email-templates';
import { getTransactionalEmailProvider, type TransactionalSendResult } from './transactional-email';

/**
 * Owner ruling Q38 (2026-10-14): the notice a customer gets after a platform
 * admin reset their two-step sign-in (staging/api/_lib/admin-mfa-reset.mjs,
 * bundled into vendor/db by scripts/build-staging.mjs). Transactional lane, so
 * no unsubscribe. Never throws: the caller reports whether it went.
 */
export async function sendTwoStepResetNotice(input: {
  to: string;
  at: Date;
  userId: string;
}): Promise<TransactionalSendResult> {
  const email = renderTwoStepResetEmail({ at: input.at });
  return getTransactionalEmailProvider().send({
    to: input.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
    idempotencyKey: `two-step-reset:${input.userId}:${input.at.toISOString()}`,
    log: { lane: 'two_step_reset', userId: input.userId },
  });
}
