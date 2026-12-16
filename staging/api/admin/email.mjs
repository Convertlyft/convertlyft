import { adminRoute } from '../_lib/admin-guard.mjs';
import { WINDOW_DAYS, emailTab, windowDays } from '../_lib/admin-ops-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/email?days=7 — tab 14, Email (decisions §1.1, §9 email_log).
 * Sends, delivered, bounced and complained from email_log (one row per send,
 * its status moved forward by the Resend webhook), and the digest's own log.
 * Recipients are masked only: email_log stores them masked, the digest log is
 * read through admin_private.digest_email_log_masked() (0262).
 *
 * Delivered / bounced / complained arrive only through the Resend webhook,
 * which answers 503 until RESEND_WEBHOOK_SECRET is set (owner step, §11), so
 * the tab says whether it is set rather than showing those counts as zero.
 */
export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = windowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: WINDOW_DAYS });
  const tab = await emailTab(days);
  tab.email.webhookConfigured = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  return json(res, 200, tab);
});
