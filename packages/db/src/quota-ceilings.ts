/**
 * CVL-173 — the quota ceilings, in one place, per the ticket's own criterion:
 * "Ceilings live in one named constants module — changing one is a one-line
 * edit, not a code hunt."
 *
 * A LEAF WITH NO IMPORTS, the same shape as `replay-retention.ts` and for the
 * same reason: a `'use client'` component that imports a VALUE from the
 * `@convertlyft/db` barrel drags `pg` into the browser bundle and fails
 * `next build` while typecheck and the whole suite stay green. Nothing here
 * imports anything, so it is safe to reach from either side.
 *
 * THESE ARE PROTECTION NUMBERS, NOT BILLING NUMBERS. This epic counts calls and
 * prices nothing; monetization is out of scope by owner instruction. Decided
 * 2026-08-15 against measured chain shapes — a full "why did conversion drop"
 * investigation is 6-9 calls, an install-verify loop is a handful of polls, a
 * weekly CI check is two.
 *
 * Deliberately conservative: raising a ceiling is painless, lowering one breaks
 * a live integration.
 *
 * The owner said "2 USD per user" on 2026-08-15. That is a SPEND cap and this
 * is a CALL counter; converting one to the other needs a measured cost-per-call
 * that does not exist in this repo, and no cost figure may be invented. It is
 * recorded on CVL-173 and deliberately not applied here.
 */

/** A window this quota counts over. */
export type QuotaBucket = 'minute' | 'day';

export interface Ceiling {
  readonly minute: number;
  readonly day: number;
}

/**
 * Per credential, whatever it is pointed at. 2/sec sustained is roughly fifteen
 * times a real investigation burst, so an honest caller never sees it, while a
 * [removed when published: a note that named a real site or a private business detail]
 * polling twelve workspaces hourly.
 */
export const PER_CREDENTIAL: Ceiling = { minute: 120, day: 20_000 };

/**
 * Per (credential, workspace), and the reason the key has a workspace in it at
 * all: without this one client agent eats the whole credential ceiling and
 * starves the other eleven.
 */
export const PER_CREDENTIAL_WORKSPACE: Ceiling = { minute: 60, day: 5_000 };

/**
 * The published demo token, per calling IP. It is on the open internet, so it
 * needs an IP dimension or one actor drains it for everyone. 20/min is enough
 * to walk the catalogue and decide we are worth recommending.
 */
export const DEMO_PER_IP: Ceiling = { minute: 20, day: 200 };

/**
 * All demo traffic together. Demo callers can never degrade a tenant, so the
 * demo has its own bucket and a hard stop. No minute ceiling: the per-IP one
 * above is what shapes burst, this one only bounds the day.
 */
export const DEMO_TOTAL_DAY = 10_000;

/**
 * The credential prefix that marks demo traffic. `Principal.credential` is
 * already a scheme-prefixed audit identity ("never a credential value"), so the
 * demo case needs no new principal kind and no new vocabulary of states — it is
 * a prefix on a string that already exists.
 *
 * NOTE the demo workspace does not exist yet: `config.demo_workspace` is marked
 * NEW (v2) in the CVL-171 PRD. Nothing in production mints a credential with
 * this prefix today, so the demo ceilings are enforceable but unexercised by
 * real traffic — stated on CVL-173 rather than reported as satisfied.
 */
export const DEMO_CREDENTIAL_PREFIX = 'demo:';

/**
 * The credential prefix that CAN span more than one workspace, and therefore
 * the only one the per-(credential, workspace) ceiling applies to.
 *
 * A PAT is bound to exactly one workspace (`api_tokens.workspace_id` is not
 * null) and an `sk` credential IS its workspace id, so for both the
 * per-workspace bucket would count identically to the credential-wide one and
 * simply cap them lower than the ticket decided. A session principal is the
 * one that genuinely moves between workspaces.
 */
export const SPANNING_CREDENTIAL_PREFIX = 'session:';

/**
 * THE ANONYMOUS GUIDE on the marketing site (The Chat, D11), per calling
 * address. It is on the open internet with no sign-in, and every call is one
 * model call we pay for, so the per-address ceiling is tight enough that a
 * person asking a few questions never sees it and a loop trips it at once.
 * The address is hashed before it becomes a bucket key — the store never
 * holds a raw IP.
 */
export const GUIDE_PER_IP: Ceiling = { minute: 3, day: 8 };

/**
 * All guide traffic together, a day. The bound that actually holds against a
 * distributed caller: however many addresses ask, the platform pays for at
 * most this many answers before the guide says come back tomorrow.
 */
export const GUIDE_TOTAL_DAY = 500;
