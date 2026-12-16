/**
 * CVL-388 S36b — WHETHER A FREE ACCOUNT MAY BE OFFERED 14 MORE DAYS OF PRO, in one place: plain ESM, so the TS
 * side (packages/db plan-overrides.ts startReoffer) and the room's JS gate (seo-allowances.mjs) read the same rule.
 *
 * Offered only to a direct account (no store billing, no store/plugin site), not paying, never comped, with no
 * override open now, that had its reverse trial (S36a), has had fewer than REOFFER_MAX re-offers, and whose last
 * trial ended at least REOFFER_GAP_DAYS ago. Behind CVL_REVERSE_TRIAL, like the trial itself.
 */
export const REOFFER_MAX = 2;
export const REOFFER_GAP_DAYS = 30;
export const REVERSE_TRIAL_REASON = 'reverse trial (S36a)';
export const REOFFER_REASON = 're-offer (S36b)';

/** $1 = billing account id. */
export const REOFFER_STATE_SQL = `
  SELECT a.billing_source IS NULL
           AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.billing_account_id = a.id AND w.origin IS NOT NULL) AS direct,
         a.stripe_subscription_id IS NULL AND coalesce(a.plan, 'free') = 'free' AS unpaid,
         NOT EXISTS (SELECT 1 FROM plan_overrides p WHERE p.billing_account_id = a.id AND p.source <> 'promo') AS never_comped,
         NOT EXISTS (SELECT 1 FROM plan_overrides p WHERE p.billing_account_id = a.id AND p.closed_at IS NULL) AS none_open,
         (SELECT count(*)::int FROM plan_overrides p WHERE p.billing_account_id = a.id AND p.reason = '${REVERSE_TRIAL_REASON}') AS trials,
         (SELECT count(*)::int FROM plan_overrides p WHERE p.billing_account_id = a.id AND p.reason = '${REOFFER_REASON}') AS reoffers,
         (SELECT max(least(coalesce(p.closed_at, p.ends_at), p.ends_at)) FROM plan_overrides p
           WHERE p.billing_account_id = a.id AND p.source = 'promo') AS last_end
    FROM billing_accounts a WHERE a.id = $1::uuid`;

/** The verdict on one REOFFER_STATE_SQL row: true when the offer may be shown (and taken). */
export function reofferAvailable(row, now = new Date(), env = process.env) {
  if (env?.CVL_REVERSE_TRIAL !== '1' || !row) return false;
  if (!row.direct || !row.unpaid || !row.never_comped || !row.none_open) return false;
  if (Number(row.trials) < 1 || Number(row.reoffers) >= REOFFER_MAX || row.last_end == null) return false;
  return new Date(row.last_end).getTime() <= now.getTime() - REOFFER_GAP_DAYS * 86_400_000;
}

/** The sentence: the true limit fact first, then the offer (S38's rule: never the button alone). */
export const reofferSentence = (limitFact) => `${limitFact} · Try Pro free for 14 more days`;

/**
 * CVL-388 S40 (0442) — THE OFFER, SHOWN: every surface that puts the re-offer in front of an account (the refusal at
 * a limit, Billing's card) records it here, once per account per UTC day, so admin's acceptance rate has an honest
 * denominator. Best-effort: a failed write never costs the owner the offer. `exec(sql, params)` runs one statement.
 */
export const RECORD_OFFERED_SQL = `
  INSERT INTO reoffer_offered (billing_account_id, day) VALUES ($1::uuid, (now() AT TIME ZONE 'UTC')::date)
  ON CONFLICT DO NOTHING`;

export async function recordReofferOffered(exec, acct) {
  if (!acct) return;
  try {
    await exec(RECORD_OFFERED_SQL, [acct]);
  } catch {
    // ponytail: best-effort; the offer still shows. Admin's denominator undercounts by the failed days.
  }
}
