/**
 * THE ONE SWITCH FOR EARLY ACCESS (MVP launch D7, owner, 2026-09-20).
 *
 * Everything is free for now and labelled "Early access". While this is
 * `false`:
 *
 *   - `GET /connect/billing` reports every tier `purchasable: false` and carries
 *     `early_access: true`, so the room offers no buy button;
 *   - `POST /connect/billing/checkout` and `POST /connect/billing/change` refuse
 *     with 409 `paid_plans_not_open` and ask Stripe for nothing.
 *
 * Early access is a PRESENTATION of `plan='free'`, not a new plan, and Stripe
 * stays wired (sandbox): the webhook, the portal and the refill are untouched.
 * Opening paid plans is this one line. `tests/billing-early-access.test.ts`
 * runs both positions.
 *
 * A constant, not an environment variable, on purpose: whether money can be
 * taken is a decision somebody reviews in a diff, not a value a deployment can
 * drift into.
 *
 * 0267: the constant itself moved to packages/db/src/paid-plans.ts, because the
 * replay door and the tracker's config endpoint (which cannot import this
 * service) read it too — one switch, three readers. Flip it there.
 */
export { PAID_PLANS_OPEN } from '../../../packages/db/src/paid-plans.ts';
