/**
 * WHO IS ASKING — named by what this server can check, never by what the app
 * says about itself (Agent Surface S3, decisions doc §3b F8).
 *
 * Automatic registration is unauthenticated, so anybody can register a client
 * called "Claude Code". The name alone is a claim. What this server CAN check
 * is where the one-time code goes, because it only ever sends it to the return
 * address the request named (exact match, authorize.ts). So:
 *
 *   document   the client named itself by an https URL and we fetched its
 *              document from that host (cimd.ts), and the code goes back to
 *              that host or this computer (CVL-1004). Named by the host.
 *   known      the code goes back to the exact https address of a product we know.
 *              Named by that product; the consent screen still says it is
 *              unverified, since it registered itself (NV-17). Listed: only the
 *              address each product publishes.
 *   local      the code goes back to this computer (loopback, or a private-use
 *              scheme an installed app registered). Shown as a local app; its
 *              own name only as a quoted claim, never the headline (CVL-1004).
 *   unverified anything else. Its own name never headlines the screen.
 */

export type ClientIdentityKind = 'document' | 'known' | 'local' | 'unverified';

export interface ClientIdentity {
  kind: ClientIdentityKind;
  /** What the screen and the token list call it. */
  name: string;
  /** The name the app gave itself. */
  claimed: string;
  /** The host that vouches for the name, for `document` and `known`. */
  by: string | null;
}

/**
 * The return address each product documents for its own connector sign-in, matched WHOLE (CVL-462 NV-17, owner
 * 7 Nov): never the host alone, because another page on the same host may pass the code on (a relay that forwards
 * the query to a target it reads from `state`). No other path, no query, no port, no user:password part.
 */
export const KNOWN_RETURN_URIS: Readonly<Record<string, string>> = {
  'https://claude.ai/api/mcp/auth_callback': 'Claude',
  'https://chatgpt.com/connector_platform_oauth_redirect': 'ChatGPT',
  'https://vscode.dev/redirect': 'VS Code',
  'https://insiders.vscode.dev/redirect': 'VS Code',
  // CVL-1032: Cursor's web page, which passes the sign-in on to the app that started it (https://cursor.com/docs/mcp,
  // "Static redirect URL", read 27 Nov 2026; the old /docs/context/mcp answers 308 there). The desktop app registers it
  // next to http://localhost:8787/callback.
  'https://www.cursor.com/agents/mcp/oauth/callback': 'Cursor',
};

/** The product whose documented return address this is, or undefined. */
export function knownReturnProduct(url: URL): string | undefined {
  if (url.protocol !== 'https:' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') return undefined;
  return Object.hasOwn(KNOWN_RETURN_URIS, url.origin + url.pathname) ? KNOWN_RETURN_URIS[url.origin + url.pathname] : undefined;
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * Private-use schemes of native apps we know, whose handler is the app itself.
 * Any other scheme may belong to a BROWSER — `microsoft-edge:https://…`,
 * `googlechromes://`, `x-safari-https://` — which opens the rest as a web page
 * and hands it the code (2026-10-10 audit). So an unknown scheme is unverified,
 * never "this computer". A new native client is added here, or names itself
 * by a metadata document.
 */
export const KNOWN_NATIVE_SCHEMES: ReadonlySet<string> = new Set(['cursor', 'vscode', 'vscode-insiders', 'windsurf', 'claude']);

/**
 * CVL-1004: may an app named by a document at `documentHost` have its code sent to this address? Only back to that
 * same host, or to this computer (loopback, a known native app). A document can sit on any host where anyone can
 * publish a file; if its code could go to another host, the screen would say "Verified by H" for a code that leaves H.
 *
 * "The same host" is WHATWG `URL.host` on both sides, compared exactly: the parser lowercases the name, turns an
 * international name into its ASCII form and drops the default port, so `CLAUDE.example` and `claude.example:443` are
 * the same host and `claude.example:8443` is not. No suffix and no "registrable domain" match: a name under the host
 * can belong to someone else (a code host's user pages are names under its own).
 */
export function documentReturnAllowed(documentHost: string, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return url.host === documentHost;
  if (url.protocol === 'http:') return LOOPBACK.has(url.hostname.toLowerCase());
  return KNOWN_NATIVE_SCHEMES.has(url.protocol.slice(0, -1).toLowerCase());
}

export function clientIdentity(input: {
  clientName: string;
  clientHost: string | null | undefined;
  redirectUri: string;
}): ClientIdentity {
  const claimed = input.clientName;
  if (input.clientHost) {
    // CVL-1004: cimd.ts keeps only such addresses, so this holds already; it is said again here so the screen can never
    // vouch for a host the code does not go back to.
    return documentReturnAllowed(input.clientHost, input.redirectUri)
      ? { kind: 'document', name: input.clientHost, claimed, by: input.clientHost }
      : { kind: 'unverified', name: claimed, claimed, by: null };
  }
  let url: URL | null = null;
  try {
    url = new URL(input.redirectUri);
  } catch {
    url = null;
  }
  if (url === null) return { kind: 'unverified', name: claimed, claimed, by: null };
  const host = url.hostname.toLowerCase();
  const product = knownReturnProduct(url);
  if (product) return { kind: 'known', name: product, claimed, by: host };
  if (url.protocol === 'http:' && LOOPBACK.has(host)) return { kind: 'local', name: claimed, claimed, by: null };
  if (KNOWN_NATIVE_SCHEMES.has(url.protocol.slice(0, -1).toLowerCase())) return { kind: 'local', name: claimed, claimed, by: null };
  return { kind: 'unverified', name: claimed, claimed, by: null };
}

/** The name the sign-in page may show (F1): a checked one, or none. */
export function signInLabel(identity: ClientIdentity): string | null {
  // A self-registered client on a known product's address ('known') is not named either (CVL-462 NV-17, owner 7 Nov):
  // the sign-in page says "an app", as the consent screen calls it unverified.
  return identity.kind === 'unverified' || identity.kind === 'known' ? null : identity.name;
}
