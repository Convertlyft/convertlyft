/**
 * Lists changed on 2026-10-27 (CVL-513, review of #1672) for rule 1 (ours) of the one classifier, `error-owner.ts`.
 * Dated like `error-owner-lists-2026-09-29.ts`: a rule change is a new file and a new `OWNER_RULES_VERSION`, so stored
 * history is never silently re-placed.
 *
 * The tag wraps the page's fetch, XMLHttpRequest and history calls (tracker.ts; the recorder's proxyHistory) to
 * observe them, and re-throws the browser's own error untouched. When the SITE's call is bad (a malformed fetch URL, an
 * XHR used in the wrong state, a cross-origin pushState), our wrapper is the innermost frame of an error that is the
 * site's. Since CVL-513(a) an 'ours' error is no longer stored as the site's at all, so these must not be ours: rule 1
 * steps aside — when the message is one of these AND the frame just below ours is the site's — and the rules after it
 * place them, as they placed them before the tag wrapped anything.
 *
 * pure data — no imports, no I/O.
 */

/** A browser API's own refusal of the page's call, forwarded through our wrapper. Matched on the exception text. */
export const FORWARDED_BROWSER_ERRORS: readonly RegExp[] = [
  // Chrome names the method: fetch, XHR open/send/setRequestHeader, History pushState/replaceState.
  /Failed to execute '(?:fetch|open|send|setRequestHeader|pushState|replaceState)' on '(?:Window|XMLHttpRequest|History)'/,
  // A fetch of a malformed URL, the whole message, as the engines word it (their sources, review of #1672): Firefox
  // MSG_INVALID_URL "{0}{1} is not a valid URL." ({0} "Window.fetch: "); WebKit FetchRequest "URL is not valid or
  // contains user credentials." and DOMURL "\"<url>\" cannot be parsed as a URL." (optionally against a base).
  /^(?:TypeError: )?(?:Invalid URL|URL is not valid(?: or contains user credentials)?|(?:Window\.fetch: )?(?:'[^']*'|\S+) is not a valid URL|"[^"]*" cannot be parsed as a URL(?: against "[^"]*")?)\.?$/,
  // Firefox's cross-origin pushState.
  /^(?:SecurityError: )?The operation is insecure\.?$/,
];
// Matched only when the frame just below our frames is the site's own (error-owner.ts siteCallsUs): the same message
// thrown inside our own code, with no site frame under it, stays ours.
