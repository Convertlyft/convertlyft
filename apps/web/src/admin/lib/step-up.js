import { adminFetch } from './api.js';

// The client half of step-up (decisions doc §2): a money action needs a TOTP
// code no older than 15 minutes. Later slices call needsStepUp() on the
// server's refusal, show <StepUpDialog>, then POST the parked action's nonce.

/** True when the server refused because the TOTP is too old. */
export function needsStepUp(error) {
  return error?.code === 'step_up_required';
}

/** Send one code; resolves on success, rejects with the server's code. */
export function submitStepUp(code, { fetchImpl = fetch } = {}) {
  return adminFetch('/api/admin/auth/mfa', { method: 'POST', body: { step: 'verify', code }, fetchImpl });
}
