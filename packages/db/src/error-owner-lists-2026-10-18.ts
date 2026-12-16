/**
 * Lists added on 2026-10-18 (CVL-388 S20, salvaged from #874) for rule 2 (extensions) of the one classifier,
 * `error-owner.ts`. Dated like `error-owner-lists-2026-09-29.ts`: a rule change is a new file and a new
 * `OWNER_RULES_VERSION`, so stored history is never silently re-placed.
 *
 * Measured on convertlyft.example, 2026-10-14: Safari reported
 * "TypeError: undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')" with one
 * frame, the page itself at line 1 — a crypto wallet's injected script — and it was stored as the site's own.
 *
 * pure data — no imports, no I/O.
 */

/**
 * A wallet's own injected code, or two wallets fighting over the same window property: decisive whatever the
 * stack says, because a site's code does not assign these or redefine them on `window`.
 */
export const INJECTED_WALLET_VALUES: readonly RegExp[] = [
  /window\.ethereum\.selectedAddress\s*=\s*undefined/i, // a wallet's in-page script (iOS wallet browsers, Safari)
  /Cannot set property (?:ethereum|solana|web3|phantom|tronWeb) of #<Window> which has only a getter/i,
  /Cannot assign to read only property '(?:ethereum|solana|web3|phantom|tronWeb)' of object '#<Window>'/i,
];

/**
 * A wallet or extension global named in the message. Not decisive alone — a site that talks to a wallet
 * calls `window.ethereum` from its own script — so rule 2 takes it only when no script of the site's own is
 * in the stack.
 */
export const WALLET_GLOBALS: readonly RegExp[] = [
  /\bwindow\.(?:ethereum|solana|phantom|web3|tronWeb|tronLink|okxwallet|keplr|trustwallet|coinbaseWalletExtension|braveSolana)\b/,
];
