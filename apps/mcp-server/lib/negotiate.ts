/**
 * PROTOCOL VERSION NEGOTIATION, and the two spec-reserved error shapes it emits.
 *
 * Split out of `dispatch.ts` on the seam the spec itself draws: version
 * agreement is decided before a method means anything, and it is the one place
 * this server emits codes from the range MCP reserves for itself.
 *
 * WHAT CHANGED AND WHY IT MATTERS. This used to be four lines inside
 * `initialize` that read `params.protocolVersion` and, for anything it did not
 * recognise, SILENTLY ANSWERED IN OUR OWN REVISION. A client that asked for one
 * thing and was told "fine" while being handed another has no way to discover
 * the substitution — it is the failure the spec added `-32022` to remove:
 *
 *   "If the server does not implement the requested version (whether the
 *    version is unknown to the server, or is a known version the server has
 *    chosen not to support), it MUST respond with an
 *    UnsupportedProtocolVersionError listing the versions it does support"
 *   — /specification/2026-07-28/basic/versioning#protocol-version-negotiation
 *
 * ON HTTP that refusal is a 400, per
 * /specification/2026-07-28/basic/transports/streamable-http#protocol-version-header.
 *
 * AN ABSENT VERSION IS STILL ACCEPTED, and that is not laxity — it is the
 * spec's own allowance: "A server that supports clients implementing protocol
 * versions earlier than 2025-06-18 (which did not define the
 * MCP-Protocol-Version header) MAY treat a request that omits the header as
 * protocol version 2025-03-26." Refusing a headerless request would break every
 * client in the field for no security gain.
 *
 * THIS DOES NOT MAKE US A MODERN SERVER, and `conformance.ts` says so on the
 * page rather than leaving a reader to infer it. A modern server also requires
 * `Mcp-Method`, `Mcp-Name`, and the `_meta` capability set on every request.
 * This one requires none of them. It is a legacy server that refuses honestly.
 */
import { SUPPORTED_REVISIONS } from './transport';

/** MCP reserves −32020…−32099 for itself. These two are used with the meanings
 *  the specification gives them, and nothing else in that range is emitted. */
export const HEADER_MISMATCH = -32020;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/** Where MCP carries the per-request protocol version in the body. */
export const PROTOCOL_VERSION_META = 'io.modelcontextprotocol/protocolVersion';

/**
 * What a request that names no revision at all is treated as.
 *
 * The spec names this value specifically — a headerless request MAY be read as
 * `2025-03-26` — so it is that value and not our own newest, which would be a
 * different and more flattering assumption about a client that told us nothing.
 */
export const FALLBACK_REVISION = '2025-03-26';

export interface VersionRefusal {
  code: number;
  message: string;
  data: Record<string, unknown>;
  /** Always 400 — both refusals are HTTP-level per the transport binding. */
  status: 400;
}

export type Negotiation = { ok: true; version: string } | { ok: false; refusal: VersionRefusal };

export interface VersionInputs {
  /** `params.protocolVersion` — the LEGACY handshake field, `initialize` only. */
  askedLegacy?: unknown;
  /** `params._meta['io.modelcontextprotocol/protocolVersion']` — the modern one. */
  askedMeta?: unknown;
  /** The `MCP-Protocol-Version` request header, mirrored from the body. */
  header?: string | null;
}

const asRevision = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/**
 * Which revision this request is speaking, or the refusal to send instead.
 *
 * THE ORDER IS THE SPEC'S: the header and the body must agree before either is
 * trusted, because "the body remains the source of truth" only helps if a
 * proxy routing on the header cannot have been routing on a different value.
 * That check is what `-32020` is for, and its failure conditions on the
 * transport page begin with exactly this one.
 */
export function negotiate(inputs: VersionInputs): Negotiation {
  const header = asRevision(inputs.header);
  const meta = asRevision(inputs.askedMeta);
  const legacy = asRevision(inputs.askedLegacy);

  if (header !== null && meta !== null && header !== meta) {
    return {
      ok: false,
      refusal: {
        code: HEADER_MISMATCH,
        message: `the MCP-Protocol-Version header says ${header} and the request body says ${meta} — they must agree`,
        data: { header, body: meta },
        status: 400,
      },
    };
  }

  // The legacy handshake field is checked too, and first, because it is the one
  // an `initialize` is actually negotiating with. A client that asks for a
  // revision we do not speak is told so rather than quietly answered in ours.
  for (const asked of [legacy, meta, header]) {
    if (asked === null) continue;
    if (!SUPPORTED_REVISIONS.includes(asked)) {
      return {
        ok: false,
        refusal: {
          code: UNSUPPORTED_PROTOCOL_VERSION,
          message: 'Unsupported protocol version',
          data: { supported: [...SUPPORTED_REVISIONS], requested: asked },
          status: 400,
        },
      };
    }
    return { ok: true, version: asked };
  }

  // Nothing stated. Accepted, per the transport binding's MAY.
  return { ok: true, version: FALLBACK_REVISION };
}

/** The version fields off a JSON-RPC `params` object, whatever shape it has. */
export function versionInputsFrom(params: unknown, header: string | null): VersionInputs {
  const p = (typeof params === 'object' && params !== null ? params : {}) as {
    protocolVersion?: unknown;
    _meta?: Record<string, unknown>;
  };
  return {
    askedLegacy: p.protocolVersion,
    askedMeta: p._meta?.[PROTOCOL_VERSION_META],
    header,
  };
}
