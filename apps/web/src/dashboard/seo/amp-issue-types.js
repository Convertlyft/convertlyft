/**
 * [removed when published: a note that named a real site or a private business detail]
 * same shape as EXTRA_ISSUE_TYPES in audit-map.js and spread into the same
 * registry, so `describeIssue` answers for them.
 *
 * Kept in their own file because the SEO folder keeps every file under 500
 * lines (tests/seo-layout-guard.test.ts): audit-map.js, copy-table.js and
 * crawler-issue-types.js all sit close to it. The copy-table classes for these
 * ids live here too (AMP_WRITTEN), beside the words they classify.
 *
 * Every one of these fires only on a site that publishes AMP pages: the AMP
 * project's own validator rejects the page, or an AMP page and its ordinary
 * page do not point at each other the way AMP requires. A site with no AMP
 * pages never sees any of them.
 */
export const AMP_ISSUE_TYPES = {
  // ── The pairing between an AMP page and its ordinary page ───────────────
  'amphtml-target-non-200': {
    severity: 'warning',
    title: 'This page’s fast mobile copy cannot be loaded (AMP)',
    explanation:
      'This page names an AMP version of itself, and that address answers with an error or a redirect, does not answer at all, or is blocked by your robots.txt file. Search engines cannot show an AMP version they cannot load.',
    howToFix:
      'Point the page’s AMP link at the AMP address that loads, or remove the link if the page no longer has an AMP version.',
  },
  'amp-html-attr-missing': {
    severity: 'warning',
    title: 'This page is listed as another page’s fast mobile copy but is not built as one (AMP)',
    explanation:
      'Another page on your site says this address is its AMP version, but this page is not built as AMP: its opening html tag does not carry the AMP marker. It cannot be shown as an AMP page.',
    howToFix: 'Serve the AMP version of the page at this address, or remove the AMP link that points here.',
  },
  'amp-canonical-to-amp': {
    severity: 'warning',
    title: 'This fast mobile copy names another fast copy as its original, not the ordinary page (AMP)',
    explanation:
      'An AMP page should name the ordinary page it is a copy of as its original, in its canonical link, or itself when there is no ordinary page. This one names a different AMP page, so neither is paired with an ordinary page.',
    howToFix: 'Change this page’s canonical link to the ordinary page it is the AMP version of.',
  },
  'amp-return-link-missing': {
    severity: 'warning',
    title: 'The ordinary page does not link back to its fast mobile copy (AMP)',
    explanation:
      'This AMP page names an ordinary page as its original, but that page does not name this one as its AMP version. The two are paired only when each names the other, so this AMP page may never be shown.',
    howToFix:
      'Add an AMP link to the ordinary page pointing at this address, or correct this page’s canonical link if it names the wrong page.',
  },
  'amp-indexable': {
    severity: 'warning',
    title: 'A fast mobile copy competes in search with its own ordinary page (AMP)',
    explanation:
      'An ordinary page names this as its AMP version, but this AMP page names itself as the original. Search engines can then treat the two as separate pages competing for the same searches.',
    howToFix: 'Change this AMP page’s canonical link to point at the ordinary page.',
  },

  // ── The markup every AMP page must carry, as AMP's validator judges it ──
  'amp-doctype-invalid': {
    severity: 'warning',
    title: 'This fast mobile copy has the wrong first line (AMP doctype)',
    explanation:
      'An AMP page must start with exactly the line <!doctype html>. This one starts with another doctype, usually an older HTML or XHTML one, so it fails AMP validation and is not shown as an AMP page.',
    howToFix: 'Make <!doctype html> the first line of the page template.',
  },
  'amp-head-missing': {
    severity: 'info',
    title: 'This fast mobile copy does not mark where its settings start and end (AMP head tag)',
    explanation:
      'The AMP rules ask for the page’s head section to be written out with <head> tags. Browsers and AMP’s validator fill it in when it is missing, so the page still works today, but it relies on that guess.',
    howToFix: 'Wrap the page’s meta tags, scripts and styles in <head> and </head>.',
  },
  'amp-body-missing': {
    severity: 'warning',
    title: 'This fast mobile copy does not mark where its content starts and ends (AMP body tag)',
    explanation:
      'AMP requires the page content to sit inside written-out <body> tags. Without them the page fails AMP validation and is not shown as an AMP page.',
    howToFix: 'Wrap the page content in <body> and </body>.',
  },
  'amp-canonical-missing': {
    severity: 'warning',
    title: 'This fast mobile copy names a main address that is not valid (AMP canonical)',
    explanation:
      'Every AMP page must carry a canonical link whose address is a valid web address, naming the ordinary page it is a copy of, or itself. AMP’s validator rejects this one’s address, so the page fails AMP validation.',
    howToFix: 'Correct the address in the page’s canonical link.',
  },
  'amp-charset-invalid': {
    severity: 'warning',
    title: 'This fast mobile copy does not state its text encoding as required (AMP charset)',
    explanation:
      'AMP pages must declare the UTF-8 encoding with a tag in their head, even when the server already sends it. This one has no such tag, or has it outside the head, so it fails AMP validation.',
    howToFix: 'Add <meta charset="utf-8"> as the first tag in the page’s head.',
  },
  'amp-viewport-invalid': {
    severity: 'warning',
    title: 'This fast mobile copy is not set to fit the phone’s screen width (AMP viewport)',
    explanation:
      'AMP pages must set their viewport to the device width, which is what makes them lay out for a phone. This one’s viewport tag does not, so it fails AMP validation.',
    howToFix: 'Add width=device-width to the content of the page’s viewport tag.',
  },
  'amp-script-invalid': {
    severity: 'warning',
    title: 'This fast mobile copy loads its required code the wrong way (AMP script)',
    explanation:
      'An AMP page loads the AMP script with one tag in its head, written exactly as AMP publishes it. Here it is missing where the page needs it, loaded the wrong way or from the wrong address, or a script of the page’s own stands in its place, which AMP does not run, so the page fails AMP validation.',
    howToFix:
      'Load the AMP script once, in the head, exactly as the AMP documentation gives it. Move a script of the page’s own into an AMP component, or remove it; structured data and the AMP component scripts stay.',
  },
  'amp-boilerplate-invalid': {
    severity: 'warning',
    title: 'This fast mobile copy’s required style block is missing or changed (AMP boilerplate)',
    explanation:
      'Every AMP page must carry a fixed block of style code, published by the AMP project, that keeps the page hidden until it is ready. Here it is missing, edited or in the wrong place, so the page fails AMP validation.',
    howToFix: 'Copy the AMP boilerplate unchanged from the AMP documentation into the page’s head.',
  },
  'amp-disallowed-html': {
    severity: 'warning',
    title: 'This fast mobile copy uses code its format does not allow (AMP)',
    explanation:
      'AMP forbids some HTML outright, such as onclick and other inline event handlers, embedded objects, and plain frames where AMP has its own component. This page contains at least one, so it fails AMP validation.',
    howToFix: 'Replace each one with the matching AMP component, or remove it.',
  },
  'amp-validation-error': {
    severity: 'warning',
    title: 'This fast mobile copy fails its format check (AMP validation)',
    explanation:
      'AMP’s validator rejects this page for a reason outside the required tags, for example styles over AMP’s size limit, an AMP image with no size, or a component without the script it needs. It is not shown as an AMP page.',
    howToFix: 'Check the page with AMP’s validator to see each error, and fix them in the page template.',
  },
};

/**
 * Their copy-table classes, as `[Impact class, check kind]` — spread into
 * WRITTEN in copy-table.js. Every one is a FACT: the validator's verdict on the
 * served markup, or a link one page makes and another does not return. A page
 * that fails AMP validation is still shown in search as its ordinary page, so
 * none of them blocks visibility; the missing <head> tag is hygiene, because
 * nothing is lost today.
 */
export const AMP_WRITTEN = {
  'amphtml-target-non-200': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-html-attr-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-canonical-to-amp': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-return-link-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-indexable': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-doctype-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-head-missing': ['hygiene', 'fact'],
  'amp-body-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-canonical-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-charset-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-viewport-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-script-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-boilerplate-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-disallowed-html': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'amp-validation-error': ['hurts-ranking-ctr-or-agent-use', 'fact'],
};
