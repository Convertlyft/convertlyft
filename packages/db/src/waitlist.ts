import type { PgDriver } from './driver';

/**
 * Landing waitlist (CVL-72 / S9): people who reach convertlyft.example without an
 * invite code leave an email here.
 *
 * The insert is duplicate-safe by design, not by luck — the landing must
 * answer a resubmit exactly like a first submit (PRD "Waitlist contract"), so
 * a second send is a no-op instead of a unique-violation the route would have
 * to interpret.
 */

export interface WaitlistRow {
  id: string;
  email: string;
  created_at: string;
}

/**
 * Add an email to the waitlist. `email` is expected already normalized
 * (trimmed + lowercased) by the caller at the request boundary.
 * Returns true when THIS call stored a new row, false when it was already on
 * the list — callers must not leak that difference to the visitor.
 */
export async function addWaitlistEmail(db: PgDriver, email: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    'INSERT INTO waitlist (email) VALUES ($1) ON CONFLICT (email) DO NOTHING RETURNING id',
    [email],
  );
  return rows.length > 0;
}
