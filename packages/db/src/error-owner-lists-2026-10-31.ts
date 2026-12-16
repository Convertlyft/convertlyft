/**
 * Lists changed on 2026-10-31 (CVL-513) for rule 3 (in-app browser) of the one classifier, `error-owner.ts`. Dated like
 * `error-owner-lists-2026-09-29.ts`: a rule change is a new file and a new `OWNER_RULES_VERSION`, so stored history is
 * never silently re-placed.
 *
 * An app on iOS can put its own script in every page it shows, and WebKit then names the PAGE as that script's file.
 * Measured on prod: this overflow had the same line and column on a Shopify shop and a Next.js site, the page has CSS on
 * those lines, it came only from Chrome on iOS and from WebKit with no Version/ in its user agent, and never from real
 * Safari, which had most of the same shop's iOS visits. Matched only with the rest of error-owner.ts iosAppScript.
 *
 * pure data — no imports, no I/O.
 */
export const IOS_APP_SCRIPT_ERRORS: readonly RegExp[] = [/^(?:RangeError: )?Maximum call stack size exceeded\.?$/];
