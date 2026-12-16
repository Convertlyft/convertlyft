/**
 * The OAuth doors the app offers, as a leaf with no imports.
 *
 * It lived in `google-auth.ts` until CVL-229, and it moved for one reason:
 * that file imports the `@convertlyft/db` barrel, which re-exports `./driver`
 * and pulls in `pg` and `@electric-sql/pglite`. The Before User Created hook
 * runs inside GoTrue's signup transaction on a 5-second budget with a database
 * transaction open at the other end, so a cold start that instantiates two
 * database drivers to read a two-element set is spent inside a window where
 * spending it fails a signup. Same reasoning `vitest.config.ts:113` records
 * for `replay-retention` — read a value from the leaf, not the barrel.
 *
 * ONE SET, TWO OPPOSITE READINGS — know this before adding a provider.
 *   `google-auth.ts:276`  NOT in this set  => let the sign-in onto /onboarding
 *   `gotrue-hook.ts`      IS  in this set  => let GoTrue create the row
 * A third entry therefore opens a GoTrue account-creation path and closes a
 * door on the invite gate in the same edit. That is intended — a provider we
 * offer must be creatable and must be gated — but it is not obvious from
 * either call site, which is why it is written here.
 */
export type OAuthProvider = 'google' | 'github';

export const OAUTH_PROVIDERS: ReadonlySet<string> = new Set(['google', 'github']);
