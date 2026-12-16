/**
 * The replay retention window — and NOTHING ELSE IN THIS FILE, on purpose.
 *
 * CVL-204 needs one number to be shared by two things that must never disagree:
 * the sweep that deletes recordings (`replay.ts`, server) and the copy that
 * tells the customer they were deleted (`app/app/replays/*`, `'use client'`).
 *
 * It cannot live behind the package barrel. `index.ts` re-exports `./driver`
 * and `./listener`, which import `pg` at value level, so a client component
 * importing any VALUE from `@convertlyft/db` drags a Postgres driver into the
 * browser bundle. That is not theoretical — it fails `next build` outright:
 *
 *   Module not found: Can't resolve 'fs'
 *   Import traces: Client Component Browser:
 *     ./node_modules/pg/lib/index.js -> ./packages/db/src/index.ts
 *     -> ./apps/web/app/app/replays/page.tsx
 *
 * Every other client component in the app imports only TYPES from this package,
 * which erase at compile time. This file is the exception that lets a VALUE
 * cross the same boundary: it is a leaf with zero imports, published as its own
 * subpath (`@convertlyft/db/replay-retention`) so the barrel is never on the
 * path. `replay.ts` re-exports it, so server code and the package's public
 * surface are unchanged and there is still exactly one definition.
 *
 * Keep this file importless. The moment it imports anything from this package,
 * the browser gets whatever that thing imports.
 *
 * Owner lock, 2026-08-14: 30 days. Pricing spec grill Q4 (owner 2026-10-11):
 * 90 days on every tier, with the chunks packed into Supabase Storage after
 * REPLAY_HOT_DAYS (0269). The clock runs forward: a recording older than the
 * old window on the day 0269 applied is already gone.
 */
export const REPLAY_RETENTION_DAYS = 90;
