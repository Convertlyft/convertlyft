import { STEP_UP_MAX_AGE_MS, adminRoute } from '../_lib/admin-guard.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/me — who is signed in, at which assurance level, and until
 * when a money action counts as stepped up. Open at aal1: the page reads it to
 * decide between the TOTP screen and the console.
 */
export default adminRoute(async (_req, res, { session }) => json(res, 200, {
  email: session.email,
  role: session.role,
  aal: session.aal,
  stepUpAt: session.stepUpAt,
  stepUpUntil: session.stepUpAt ? new Date(session.stepUpAt.getTime() + STEP_UP_MAX_AGE_MS) : null,
}), { aal: 'aal1' });
