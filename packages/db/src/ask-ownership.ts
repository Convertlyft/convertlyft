/**
 * WHO OWNS ASK'S BACKGROUND WORK (CVL-648, Ask S4; owner G8 layer 4, G20).
 *
 * Every watcher and check-back belongs to a member: the member whose question or press set it up (ask_turns.member_id
 * of the turn it posts into). It runs as a queued step like any other (G9: run_after on a queued step), so before each
 * run the worker re-derives that member's authority from the live seat and account rows (ask-step-credential.ts). When
 * the member has lost the seat, the ai_spend right or the account is suspended, the work PAUSES and says why: it is
 * not deleted, and nothing runs on the member's behalf until someone with a seat takes it over.
 *
 * Watchers (stories 17, 18) and check-backs are not built yet. This is the check they call, and runOnce
 * (ask-worker.ts) already applies it to every step: a live question whose member lost the seat ends `access_revoked`.
 * The reason is a code; the owner's words for each come from the glossary flow in the UI story.
 */
import { deriveAuthority, type Authority, type AuthorityRefusal, type CredentialStore, type StepLease } from './ask-step-credential';

/** Why owned work paused: the member lost what it runs on. `no_lease` is not a pause: the step is not this worker's. */
export type PauseReason = Exclude<AuthorityRefusal, 'no_lease'>;

export type OwnershipVerdict =
  | { run: true; authority: Extract<Authority, { ok: true }> }
  | { run: false; pause: true; reason: PauseReason }
  | { run: false; pause: false; reason: 'no_lease' };

/** What to do with owned work, from an authority already derived. */
export function ownershipVerdict(authority: Authority): OwnershipVerdict {
  if (authority.ok) return { run: true, authority };
  if (authority.reason === 'no_lease') return { run: false, pause: false, reason: 'no_lease' };
  return { run: false, pause: true, reason: authority.reason };
}

/** The check a watcher or check-back run makes before it does anything. */
export async function checkOwnership(db: CredentialStore, lease: StepLease): Promise<OwnershipVerdict> {
  return ownershipVerdict(await deriveAuthority(db, lease));
}
