/**
 * EXPERIENCE — is it fast, usable and safe? (crawler S49)
 *
 * The crawler's score research puts every finding in one of four pillars, and
 * Experience is the last: security, speed and weight, how a page behaves on a
 * phone, whether its markup and character encoding are sound, and whether a
 * screen reader or a keyboard can use it. Crawler S49 took every Experience
 * type its fixture harness had not yet proved and either proved it — a corpus
 * page where it fires, one where it stays silent, and the finding read back
 * out of the crawler's database through both of its entry points — or cut it
 * from the catalogue. Seven were cut; every other Experience type is proved.
 *
 * THE WORDS ARE IN TWO FILES, BY THE 500-LINE CEILING `seo-layout-guard.test.ts`
 * holds this folder to:
 *
 *   EXPERIENCE_ISSUE_TYPES          here: security, markup and encoding, speed
 *                                   and weight, pictures and phones — the shape
 *                                   of `crawler-issue-types.js`, read through
 *                                   `describeIssue`.
 *   ACCESSIBILITY_ISSUE_TYPES       `accessibility-issue-types.js`, with its
 *   ACCESSIBILITY_ROWS              rows beside it.
 *   EXPERIENCE_DESCRIPTORS          here: both word tables in one, which
 *                                   `audit-map.js` spreads into the registry.
 *   EXPERIENCE_ROWS                 here: every new row's Impact class and check
 *                                   kind — the shape of `WRITTEN` in
 *                                   `copy-table.js`, spread in by `pillar-rows.js`.
 *   EXPERIENCE_UPSTREAM_CORRECTIONS here: the crawler's words for an id whose
 *                                   open-seo words `audit-issues.js` keeps
 *                                   verbatim and which describe another check.
 *
 * The fixes are generic: a header, a tag or a setting to change, never a step
 * in one particular host or CMS.
 */

import { ACCESSIBILITY_ISSUE_TYPES } from './accessibility-issue-types';

export const EXPERIENCE_ISSUE_TYPES = {
  // ── Security ─────────────────────────────────────────────────────────────
  'mixed-content': {
    severity: 'critical',
    title: 'Secure page loads something over HTTP',
    explanation:
      'This https page loads a script, stylesheet, image, frame or other file from an http:// address. Browsers block such files or warn about them, so the page can show up broken, and the file itself can be read or changed on the way.',
    howToFix: 'Load every file the page uses from an https:// address, or from the site’s own path.',
  },
  'outbound-http-links': {
    severity: 'info',
    title: 'Secure page links to HTTP addresses',
    explanation:
      'This https page has links that point at http:// addresses. Nothing on this page is less secure for it, but a visitor who follows one leaves https, and some browsers warn before they do.',
    howToFix: 'Point the links at the https version of each address where the other site offers one.',
  },
  'missing-hsts': {
    severity: 'warning',
    title: 'Browsers are not told to use only the secure address (HSTS)',
    explanation:
      'This https page is sent without a Strict-Transport-Security header. A browser that is sent to the http address — by an old link or a typed domain — makes that first request unencrypted before it is redirected, and that request can be intercepted.',
    howToFix:
      'Send Strict-Transport-Security: max-age=31536000 on every https response, and add includeSubDomains once every subdomain serves https.',
  },
  'hsts-max-age-too-short': {
    severity: 'warning',
    title: 'Secure-only rule for browsers runs out too soon (HSTS)',
    explanation:
      'The page sends Strict-Transport-Security, but its max-age is under 180 days, or the header has no max-age at all. Browsers ignore a header without max-age. A short max-age is valid, but the browser forgets the rule soon after each visit, so a visitor who comes back later can again make their first request unencrypted.',
    howToFix: 'Raise max-age to at least 15552000 (180 days); a year, 31536000, is what the browsers’ HSTS preload list asks for.',
  },
  'missing-csp': {
    severity: 'info',
    title: 'No Content-Security-Policy',
    explanation:
      'The page is sent without a Content-Security-Policy header, so if an attacker manages to inject a script into it, the browser has no rule telling it not to run.',
    howToFix:
      'Send a Content-Security-Policy that lists where scripts, styles and other files may load from. Start in report-only mode to see what a strict policy would block.',
  },
  'csp-allows-unsafe-inline': {
    severity: 'warning',
    title: 'Security policy lets code written into the page run unchecked (Content-Security-Policy)',
    explanation:
      'The page’s Content-Security-Policy lets any inline script run (\'unsafe-inline\' with no nonce or hash), which is the kind of injected script the policy exists to stop.',
    howToFix:
      'Move inline scripts into files, or give each one a nonce or a hash in the policy, then remove \'unsafe-inline\'.',
  },
  'missing-security-headers': {
    severity: 'info',
    title: 'X-Frame-Options or X-Content-Type-Options missing',
    explanation:
      'The page is sent without X-Frame-Options, without X-Content-Type-Options, or without both. The first stops another site showing the page in a frame to trick people into clicking; the second stops a browser guessing a file’s type and running it as something else.',
    howToFix:
      'Send X-Content-Type-Options: nosniff and X-Frame-Options: SAMEORIGIN on every response.',
  },
  'missing-referrer-policy': {
    severity: 'info',
    title: 'Page does not limit what it tells linked sites about its address (Referrer-Policy)',
    explanation:
      'The page sets no Referrer-Policy header, so how much of its address it shares with the sites it links to is left to each browser. Current browsers default to a safe policy; older ones send the full address.',
    howToFix: 'Send Referrer-Policy: strict-origin-when-cross-origin, or a stricter policy.',
  },
  'unsafe-cross-origin-links': {
    severity: 'warning',
    title: 'Links open another site in a new tab without noopener',
    explanation:
      'The page has links that open another site in a new tab (target="_blank") without rel="noopener". In older browsers the page that opens can redirect this one behind the visitor’s back. Current browsers apply noopener on their own.',
    howToFix: 'Add rel="noopener" to every link that opens another site in a new tab.',
  },
  'protocol-relative-links': {
    severity: 'warning',
    title: 'Files loaded from addresses with no scheme',
    explanation:
      'The page loads a script, stylesheet, image or other file from an address that starts with // and no http: or https:. The file then takes the page’s own scheme, so on an http page it is fetched without encryption.',
    howToFix: 'Write the full https:// address for every file the page loads.',
  },
  'form-on-http': {
    severity: 'critical',
    title: 'Form on a page that is not secure (HTTP)',
    explanation:
      'The page has a form and is served over plain http, so anyone on the same network can read or change what a visitor types, and browsers mark the page as not secure.',
    howToFix: 'Serve the page over https and redirect its http address there.',
  },
  'insecure-form-action': {
    severity: 'critical',
    title: 'Form sends its data to an HTTP address',
    explanation:
      'A form on this https page posts to an http:// address, so what a visitor types leaves the page unencrypted. Browsers warn before sending it.',
    howToFix: 'Point the form’s action at an https:// address.',
  },
  'bad-content-type': {
    severity: 'warning',
    title: 'HTML page sent without a content type',
    explanation:
      'The server sent this HTML page with no Content-Type, or an empty one, so a browser has to guess what the document is. A browser told not to guess may refuse to show it.',
    howToFix: 'Send Content-Type: text/html; charset=utf-8 with every HTML page.',
  },
  'variant-redirect-http-downgrade': {
    severity: 'warning',
    title: 'Another spelling of the address redirects through a page that is not secure (HTTP)',
    explanation:
      'Another spelling of this https address (with or without a trailing slash, for example) redirects to the right page, but through an http:// address on the way. A browser that does not already know the site makes that hop unencrypted.',
    howToFix: 'Make the redirect point straight at the final https:// address.',
  },

  // ── Markup and character encoding ────────────────────────────────────────
  'charset-not-first': {
    severity: 'warning',
    title: 'Character encoding declared too late',
    explanation:
      'The page declares its character encoding after its first 1,024 bytes. A browser looks only that far before guessing, so it may start with the wrong encoding and show accented letters wrongly, or start again.',
    howToFix: 'Put <meta charset="utf-8"> at the very top of the head, before any comment or script.',
  },
  'charset-not-utf8': {
    severity: 'warning',
    title: 'Character encoding is not UTF-8',
    explanation:
      'The page declares an older character encoding rather than UTF-8. Any character outside that encoding’s range cannot be written in it, and tools that read the page again may get the encoding wrong.',
    howToFix: 'Save the page as UTF-8 and declare <meta charset="utf-8">.',
  },
  'content-type-charset-invalid': {
    severity: 'warning',
    title: 'Content-Type names an encoding that does not exist',
    explanation:
      'The server’s Content-Type header names a character encoding no browser recognises, usually a typo. The browser ignores it and guesses, so accented letters can show wrongly.',
    howToFix: 'Send charset=utf-8 in the Content-Type header.',
  },
  'missing-body-tag': {
    severity: 'critical',
    title: 'Page code does not mark where its content starts (no body tag)',
    explanation:
      'The page’s content follows the head with no <body> tag. Browsers add one for themselves, so the page still shows, but a tool that reads the markup as it was sent cannot tell where the content begins.',
    howToFix: 'Wrap the page’s content in a <body> element.',
  },
  'multiple-body-tags': {
    severity: 'critical',
    title: 'Page code marks the start of its content twice (two body tags)',
    explanation:
      'The page opens a second <body> partway down, usually where two templates were joined. Browsers merge the two and keep going, but the markup no longer says what its structure is.',
    howToFix: 'Remove the second <body> tag so the page has exactly one.',
  },
  'html-over-2mb': {
    severity: 'warning',
    title: 'Page larger than Google reads',
    explanation:
      'The page’s HTML is over 2 MB before compression. Google reads only the first 2 MB of a page, so anything after that point — text, links, structured data — is never seen.',
    howToFix:
      'Bring the HTML under 2 MB: move inlined data and images out into files, and split very long lists into pages.',
  },
  'contains-plugins': {
    severity: 'warning',
    title: 'Content needs a browser plugin',
    explanation:
      'The page embeds content with an object, embed or applet element that needs a plugin. Current browsers run no plugins, so visitors see nothing there and search engines cannot read it.',
    howToFix: 'Replace it with HTML: a video or audio element, an image, or text.',
  },
  'uses-flash': {
    severity: 'critical',
    title: 'Page uses Flash',
    explanation: 'The page embeds Flash content. Flash has not run in any browser since 2021, so this part of the page shows nothing.',
    howToFix: 'Replace the Flash content with HTML, video or images.',
  },

  // ── Speed and weight ─────────────────────────────────────────────────────
  'no-caching-headers': {
    severity: 'info',
    title: 'Browsers download the page in full on every visit (no caching)',
    explanation:
      'The page was sent with no Cache-Control, Expires, ETag, Last-Modified or Age header, so a browser cannot keep a copy or check cheaply whether it changed, and downloads it in full on every visit.',
    howToFix:
      'Send Cache-Control with a lifetime that suits the page — a short max-age, or no-cache with an ETag, for a page that changes often.',
  },
  'third-party-scripts-heavy': {
    severity: 'info',
    title: 'More than five pieces of code from other sites',
    explanation:
      'The page loads more than five scripts from other sites. Each needs its own connection and runs code the site does not control, and together they are a common reason a page is slow to respond.',
    howToFix: 'Remove the scripts the page no longer needs, and load the rest with async or defer.',
  },
  'excessive-dom-size': {
    severity: 'warning',
    title: 'Page built from more than 1,500 parts (DOM size)',
    explanation:
      'The page is made of more than 1,500 HTML elements. Every one costs memory and work each time the page changes or is laid out again, which makes it slower to respond, most of all on a phone.',
    howToFix: 'Simplify the markup, and show long lists or tables a page at a time.',
  },

  // ── Pictures ─────────────────────────────────────────────────────────────
  'image-oversized': {
    severity: 'warning',
    title: 'Picture over 100 KB',
    explanation:
      'A picture on this page is more than 100 KB. On a phone connection a heavy picture is often the largest wait before the page looks finished.',
    howToFix: 'Resize the picture to the size it is shown at and save it compressed, in WebP or AVIF where you can.',
  },
  'images-missing-size-attributes': {
    severity: 'info',
    title: 'Picture without a width and height',
    explanation:
      'A picture on this page has no width and height, so the browser cannot leave room for it, and the text moves when it arrives. That jump is what layout-shift scores measure.',
    howToFix: 'Give each img a width and height attribute, or an aspect ratio in its style.',
  },
  'has-background-images': {
    severity: 'info',
    title: 'Picture set as a background, so it has no description',
    explanation:
      'The page shows a picture as a CSS background image. A background has no alt text and is not treated as part of the page’s content, so a picture that matters is lost to screen readers and image search.',
    howToFix: 'Keep backgrounds for decoration, and show a picture that matters with an img element and alt text.',
  },

  // ── Phones ───────────────────────────────────────────────────────────────
  'viewport-not-set': {
    severity: 'critical',
    title: 'Page not set up to fit phone screens (viewport)',
    explanation:
      'The page has no viewport meta tag, so a phone lays it out at desktop width and shrinks it to fit. Text is too small to read without zooming, and Google judges pages as phones show them.',
    howToFix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the head.',
  },
  'viewport-not-scalable': {
    severity: 'warning',
    title: 'Zooming switched off on phones',
    explanation:
      'The page’s viewport tag turns pinch-to-zoom off, or sets a maximum-scale below 2. Someone who needs larger text cannot get it.',
    howToFix: 'Remove the setting that turns zoom off from the viewport tag, and any maximum-scale below 5.',
  },
  'mobile-alternate-link': {
    severity: 'warning',
    title: 'Separate page for phones',
    explanation:
      'The page points phones at a separate copy of itself with a media-qualified alternate link. Two copies of every page have to be kept in step, and each needs its own links and redirects to stay correct.',
    howToFix: 'Serve one page that adapts to the screen. If you keep the phone copies, make sure each links back with a canonical.',
  },
};

/** Both descriptor tables of the pillar, as `describeIssue`'s registry spreads
 *  them: one name there keeps audit-map.js inside the folder's line ceiling.
 *  Their keys are disjoint (seo-copy-table-experience.test.ts). */
export const EXPERIENCE_DESCRIPTORS = { ...EXPERIENCE_ISSUE_TYPES, ...ACCESSIBILITY_ISSUE_TYPES };

/**
 * THE CRAWLER'S WORDS FOR AN ID WHOSE UPSTREAM WORDS DESCRIBE ANOTHER CHECK.
 * `audit-issues.js` keeps open-seo's dictionary verbatim, and its slow-response
 * names a 1.5-second response; the crawler's threshold is a first byte later
 * than 600 ms, confirmed by a second request. S49 opens the row, so an owner
 * reads these words. Spread into `describeIssue`'s registry right after
 * AUDIT_ISSUE_TYPES, beside S48's UPSTREAM_CORRECTIONS.
 */
export const EXPERIENCE_UPSTREAM_CORRECTIONS = {
  'slow-response': {
    severity: 'warning',
    title: 'Server slow to answer',
    explanation:
      'The server took more than 600 milliseconds to send the first byte of this page, and a second try was no faster wherever the server answered it. Nothing on the page can start to load until that first byte arrives.',
    howToFix:
      'Look at the server’s and the database’s time for this page first, then cache it, or serve it from a CDN.',
  },
};

/**
 * Impact class and check kind for every Experience row S49 writes, in the
 * shape of `WRITTEN` in copy-table.js. A FACT is read off a response, a tag
 * or a browser's own accessibility rule; a THRESHOLD compares a number with a
 * limit — a byte count, a time, a lifetime, a ratio, a count of elements —
 * and shows only once the crawler's harness has proved it (`HARNESS_SCORED`).
 */
export const EXPERIENCE_ROWS = {
  'outbound-http-links': ['hygiene', 'fact'],
  'missing-hsts': ['hygiene', 'fact'],
  'hsts-max-age-too-short': ['hygiene', 'threshold'],
  'missing-csp': ['hygiene', 'fact'],
  'csp-allows-unsafe-inline': ['hygiene', 'fact'],
  'missing-security-headers': ['hygiene', 'fact'],
  'missing-referrer-policy': ['hygiene', 'fact'],
  'unsafe-cross-origin-links': ['hygiene', 'fact'],
  'protocol-relative-links': ['hygiene', 'fact'],
  'form-on-http': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'insecure-form-action': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'bad-content-type': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'variant-redirect-http-downgrade': ['hygiene', 'fact'],
  'charset-not-first': ['hygiene', 'threshold'],
  'charset-not-utf8': ['hygiene', 'fact'],
  'content-type-charset-invalid': ['hygiene', 'fact'],
  'missing-body-tag': ['hygiene', 'fact'],
  'multiple-body-tags': ['hygiene', 'fact'],
  // Proved by crawler S7; it reached this table from the snapshot with no words.
  'html-over-2mb': ['blocks-search-visibility', 'threshold'],
  'contains-plugins': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'uses-flash': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'no-caching-headers': ['hygiene', 'fact'],
  'third-party-scripts-heavy': ['hygiene', 'threshold'],
  'excessive-dom-size': ['hygiene', 'threshold'],
  'image-oversized': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'images-missing-size-attributes': ['hygiene', 'fact'],
  'has-background-images': ['hygiene', 'fact'],
  'viewport-not-set': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'viewport-not-scalable': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'mobile-alternate-link': ['hygiene', 'fact'],
};
