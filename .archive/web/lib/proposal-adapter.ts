import 'server-only';
import type { ProposalAdapter, ProposalRow } from '@convertlyft/db';
import { isConnectProvider, type ConnectProvider } from './connect-channels';
import {
  directTransport,
  isAllowedGoogleHost,
  type GoogleApiRequest,
} from './google-transport';
import { pipedreamProxyTransport } from './pipedream';
import { getToken, mutate } from './seo-connectors';

/**
 * CVL-119 — binding the approval queue to the real vendor.
 *
 * The queue owns WHEN a change happens (approve, lock, state-check,
 * staleness, once and only once); this owns HOW it reaches Google. Both
 * halves stay thin because the write path is already built: CVL-94's
 * `mutate` carries the envelope, the retry policy, the idempotency ledger
 * and the read-shaped-op refusal, so nothing here re-implements any of it.
 *
 * A proposal declares its own ops, which is only safe because the guards
 * bind HERE, at the row boundary, before anything downstream sees them:
 *
 *  - the host must be Google's. The proxy transport enforces that too, but
 *    the direct transport does a bare fetch with the tenant's bearer token
 *    and checks nothing — so relying on "the transport will catch it" would
 *    make this module's safety depend on which lane the vault happened to
 *    resolve.
 *  - a READ may not be write-shaped. Reads bypass `mutate` entirely, which
 *    means they bypass its idempotency ledger and the fix ledger with it; a
 *    `:mutate` verb smuggled into `read` would be an unrecorded vendor
 *    mutation, executed twice per apply.
 */

/** What a proposal must carry for this adapter to act on it. */
export interface ProposalOps {
  provider: ConnectProvider;
  /** The entity read, for the staleness check on both flows. */
  read: GoogleApiRequest;
  /** The write. Present on `detail` (apply) and `revert_plan` (undo). */
  write: GoogleApiRequest;
}

function parsedUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isApiRequest(value: unknown): value is GoogleApiRequest {
  if (!value || typeof value !== 'object') return false;
  const req = value as Partial<GoogleApiRequest>;
  if (req.method !== 'GET' && req.method !== 'POST') return false;
  const url = parsedUrl(req.url);
  // The allowlist binds at the row, not at whichever transport gets picked.
  return url !== null && isAllowedGoogleHost(url.hostname);
}

/** A read that carries a write verb would mutate the account outside the
 *  ledger, so it is not a read. */
function isReadShaped(req: GoogleApiRequest): boolean {
  const url = parsedUrl(req.url);
  return url !== null && !/:mutate$/.test(url.pathname);
}

/**
 * Validate at the boundary: a proposal row is data, and data that is about
 * to become a vendor call gets checked before it is trusted — not because
 * the transport's allowlist is weak, but because a malformed op should read
 * as a bad proposal here rather than as a vendor error three layers down.
 */
export function readProposalOps(value: unknown): ProposalOps | null {
  if (!value || typeof value !== 'object') return null;
  const ops = value as Record<string, unknown>;
  if (typeof ops.provider !== 'string' || !isConnectProvider(ops.provider)) return null;
  if (!isApiRequest(ops.read) || !isApiRequest(ops.write)) return null;
  if (!isReadShaped(ops.read)) return null;
  return { provider: ops.provider, read: ops.read, write: ops.write };
}

/**
 * The write op for whichever half is running. Apply passes `detail`, undo
 * passes `revert_plan`, and BOTH must declare their own — there is no
 * fallback, because a revert plan that failed to parse falling back to the
 * apply's write op would re-apply the fix under the undo's key. That is the
 * one outcome this whole subsystem exists to make impossible.
 */
export function readPlanWrite(value: unknown): GoogleApiRequest | null {
  if (!value || typeof value !== 'object') return null;
  const write = (value as Record<string, unknown>).write;
  return isApiRequest(write) ? write : null;
}

/** The live-state read, through whichever transport the vault resolved. */
async function readVendorState(
  workspaceId: string,
  provider: ConnectProvider,
  op: GoogleApiRequest,
): Promise<unknown> {
  const tok = await getToken(workspaceId, provider);
  if (tok.status !== 'token') {
    // Not a state: we could not look. The queue answers `unreadable` and
    // writes nothing, which is the correct response to "we cannot see what
    // we are about to change" — and it is NOT reported to the owner as
    // drift, because no drift was observed.
    throw new Error(`cannot read vendor state: ${tok.status}`);
  }
  const transport =
    tok.transport === 'direct'
      ? directTransport(tok.accessToken)
      : pipedreamProxyTransport(workspaceId, tok.accountId);
  return transport.send(op);
}

/**
 * The adapter the queue drives. `plan` is whichever side the queue is
 * running — `detail` for an apply, `revert_plan` for an undo — and both
 * carry their own `write` op.
 */
export function googleProposalAdapter(workspaceId: string): ProposalAdapter {
  return {
    async readState(proposal: ProposalRow): Promise<unknown> {
      const ops = readProposalOps(proposal.detail);
      if (!ops) throw new Error('proposal detail does not declare a valid read op');
      return readVendorState(workspaceId, ops.provider, ops.read);
    },

    async mutate(proposal: ProposalRow, plan: unknown, idempotencyKey: string): Promise<unknown> {
      const declared = readProposalOps(proposal.detail);
      if (!declared) throw new Error('proposal detail does not declare a valid write op');
      const write = readPlanWrite(plan);
      if (!write) throw new Error('proposal plan does not declare a valid write op');

      const outcome = await mutate(workspaceId, declared.provider, write, idempotencyKey);
      if (!outcome.ok) {
        // Throwing is how the queue learns the write did not confirm — it
        // records apply_failed and stops. The code travels in the message
        // so the platform owner sees WHICH failure without the site owner
        // ever seeing a vendor string.
        throw new Error(`vendor mutation failed: ${outcome.code}`);
      }
      return outcome.result;
    },
  };
}
