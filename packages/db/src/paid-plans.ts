/**
 * THE PHASE SWITCH (pricing spec §0 "Early access — everything is free for
 * now", §8 step 8). While false: the pricing page is off, every account is
 * Free with a grant, and the three meters (0267) are counted and shown but
 * nothing is limited — no replay sampling, no 2x pause, no hard stop. The
 * owner flips it once steps 1–7 of §8 are done.
 *
 * Lives in packages/db so the replay door (storeReplayChunk), the tracker's
 * config endpoint and the usage read all read ONE constant; the connect
 * server's early-access.ts re-exports it.
 */
export const PAID_PLANS_OPEN = true;
