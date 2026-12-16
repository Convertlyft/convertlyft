/**
 * Descriptors for the crawler's own finding ids — ones with no open-seo or
 * DataForSEO equivalent, so neither `audit-issues.js` nor `EXTRA_ISSUE_TYPES`
 * in `audit-map.js` holds their words. Same shape and same rule as both:
 * severity, what it is, what to do.
 *
 * They came out of `audit-map.js` when it crossed the 500-line ceiling
 * `seo-layout-guard.test.ts` holds the folder to. `describeIssue` reads this
 * table beside the other two, so a copy-table row resolves its words here
 * exactly as it did there.
 */

export const CRAWLER_ISSUE_TYPES = {
  // ── The limits and rules Google documents (crawler S7) ──────────────────
  // Every number below is one Google or the standard it follows publishes;
  // the crawler cites each source beside its check in src/audit/issues.ts.
  'critical-tags-past-2mb': {
    severity: 'critical',
    title: 'Important instructions for Google sit past the first 2 MB, which Google does not read',
    explanation:
      'Google reads only the first 2 MB of a page, measured before compression, and ignores the rest. This page is larger than that, and a tag Google relies on — the canonical, a robots instruction, the language alternates or the structured data — comes after the cutoff, or the first link on the page does. Google never sees it, so it does nothing there.',
    howToFix:
      'Move those tags to the top of the page head, ahead of large inline scripts, styles or data, and bring the page under 2 MB.',
  },
  'resource-over-2mb': {
    severity: 'warning',
    title: 'A script or style file the page loads is larger than Google reads (over 2 MB)',
    explanation:
      'Google reads only the first 2 MB of each script and stylesheet a page uses, measured before compression. A file this page loads is larger, so Google gets a cut-off copy and may see the page broken or incomplete.',
    howToFix:
      'Split the file into smaller ones, or remove code the page does not use, until each file is under 2 MB uncompressed.',
  },
  'robots-header-meta-conflict': {
    severity: 'warning',
    title: 'The server and the page give search engines opposite instructions',
    explanation:
      'The server sends an X-Robots-Tag header that says the opposite of the page’s own robots tag: one says noindex and the other index, or one says nofollow and the other follow. Google obeys the stricter of the two, whichever says it, so one of the two instructions is being ignored.',
    howToFix:
      'Decide what the page should do, then remove the instruction that says otherwise. A server-wide header left over from a staging server is a common cause.',
  },
  'x-content-type-options-invalid': {
    severity: 'info',
    title: 'X-Content-Type-Options has a value browsers ignore',
    explanation:
      'The header is sent, but with a value other than nosniff — the only value browsers act on. Anything else is ignored, so the protection the header is there for is not switched on.',
    howToFix: 'Set the header to exactly: X-Content-Type-Options: nosniff.',
  },
  'x-frame-options-invalid': {
    severity: 'info',
    title: 'X-Frame-Options has a value browsers do not act on',
    explanation:
      'The header is sent, but with a value other than DENY or SAMEORIGIN. Browsers ignore other values, including the old ALLOW-FROM, so other sites can still show this page inside a frame.',
    howToFix:
      'Set the header to DENY or SAMEORIGIN, or use a Content-Security-Policy frame-ancestors rule instead.',
  },
  'referrer-policy-unsafe': {
    severity: 'warning',
    title: 'Referrer-Policy shares full page addresses with other sites',
    explanation:
      'The policy browsers apply on this page sends its full address, including the path and query string, to the other sites it links to or loads from. That can leak private links, such as password-reset or internal search addresses.',
    howToFix:
      'Set Referrer-Policy to strict-origin-when-cross-origin, which is what browsers do when no policy is set, or to a stricter value.',
  },
  'robots-txt-too-large': {
    severity: 'warning',
    title: 'Your site’s rules for bots are longer than Google reads (robots.txt)',
    explanation:
      'Google reads the first 500 KiB of robots.txt and ignores the rest. This file is larger, so any rule after that point has no effect on Google.',
    howToFix:
      'Shorten the file until it is under 500 KiB: group similar rules, and use wildcards instead of listing addresses one by one.',
  },
  'sitemap-too-many-urls': {
    severity: 'warning',
    title: 'A sitemap file lists more than 50,000 addresses',
    explanation:
      'One sitemap file may list at most 50,000 addresses, and one sitemap index at most 50,000 sitemaps. This file lists more.',
    howToFix: 'Split it into several sitemap files and list them in a sitemap index.',
  },
  'sitemap-too-large': {
    severity: 'warning',
    title: 'A sitemap file is larger than 50 MB',
    explanation:
      'One sitemap file may be at most 50 MB before compression. This one is larger, and compressing it does not help, because the limit applies to the uncompressed file.',
    howToFix: 'Split it into several sitemap files and list them in a sitemap index.',
  },
  'sitemap-cross-host-urls': {
    severity: 'warning',
    title: 'A sitemap lists addresses on another site',
    explanation:
      'A sitemap may list only addresses on its own host. This one lists addresses somewhere else, and search engines ignore them unless that other site points to this sitemap from its own robots.txt.',
    howToFix: 'List those addresses in a sitemap on their own site instead.',
  },
  'sitemap-url-broken': {
    severity: 'warning',
    title: 'The sitemap lists pages that return an error',
    explanation:
      'Some addresses in the sitemap returned an error, such as not found, when they were requested. A sitemap should list only live pages you want in search results.',
    howToFix: 'Remove those addresses from the sitemap, or bring the pages back.',
  },
  'sitemap-url-not-canonical': {
    severity: 'info',
    title: 'The sitemap lists pages that name a different main version',
    explanation:
      'Some pages in the sitemap name a different address as their main (canonical) version. Search engines expect a sitemap to list main versions only, so the sitemap and the pages disagree about which address should appear in results.',
    howToFix: 'List the main address in the sitemap instead of the one that points to it.',
  },

  // ── Language versions, complete (crawler S8) ────────────────────────────
  // Hreflang is how a page names its versions for other languages and
  // regions. The crawler reads it from all three places it can be declared —
  // the page's head, the server's Link header and the sitemap — and judges
  // the other end of a link only where it opened that page.
  'hreflang-inconsistent': {
    severity: 'warning',
    title: 'Two language versions disagree about which is which',
    explanation:
      'A language version this page lists links back to it under a different language or region code than this page gives itself — this page says "en", the other calls it "en-US". Search engines match versions by those codes, and a set whose pages disagree about them may be ignored.',
    howToFix:
      'Use one code for each page, the same everywhere the page is listed: in its own tags and in every other version’s.',
  },
  'hreflang-noindex-returns': {
    severity: 'warning',
    title: 'A language version is hidden from search',
    explanation:
      'One of the language versions this page lists tells search engines not to index it. That version cannot be shown to the readers it was written for, and search engines may set aside the links that point to it.',
    howToFix:
      'Let that version be indexed, or remove it from the list of versions on every page that names it.',
  },
  'hreflang-non-canonical-return': {
    severity: 'warning',
    title: 'A language version points to a different main address',
    explanation:
      'One of the language versions this page lists names another address as its main (canonical) version. Search engines only follow language versions between main addresses, so that version may not be shown to its readers.',
    howToFix:
      'List the main address of that version instead, on every page that lists it.',
  },
  'hreflang-multiple-entries': {
    severity: 'warning',
    title: 'One language code points to two different pages',
    explanation:
      'This page gives the same language or region code to two or more different addresses — in its own tags, in the server’s Link header, in the sitemap, or between them. Search engines need one address per code, so they have to guess which one you meant.',
    howToFix:
      'Keep one address for each code. If the versions are listed in more than one place, make every place list the same ones.',
  },
  'hreflang-not-using-canonical': {
    severity: 'warning',
    title: 'The language versions leave out this page’s main address',
    explanation:
      'This page names another address as its main (canonical) version, and its list of language versions never includes that main address — it lists this copy instead. Search engines only read language versions for main addresses, so this list describes a page they are not going to show.',
    howToFix:
      'Put the list of language versions on the main page, and use the main address for this language in it.',
  },
  'hreflang-outside-head': {
    severity: 'warning',
    title: 'A language version link is outside the page head',
    explanation:
      'One of the tags that lists this page’s language versions sits in the body of the page, not in its head. Search engines only read these tags in the head, so that one does nothing. Often the cause is an element that does not belong in the head, which ends it early and pushes every tag after it into the body.',
    howToFix:
      'Move the language version tags into the head, above anything that could end it.',
  },
  'main-content-language-mismatch': {
    severity: 'warning',
    title: 'The page’s main text is not in the language it says it is',
    explanation:
      'The page says it is written in one language, but the main text on it — not the menus or the footer — is in another. Search engines work out a page’s language from its words, not from that setting, so this page is shown to readers of the language it is really in, while tools that trust the setting treat it as something else.',
    howToFix:
      'Translate the main text, or change the page’s language setting (the lang attribute on its html tag) to the language it is written in.',
  },

  // ── Pagination and filtered listings (crawler S10) ──────────────────────
  // Google's pagination and faceted-navigation guides. A page counts as part
  // of a paginated list from how the site is built — a numbered pager, a
  // Next or Older posts link, or a page number in the address on the same
  // layout — never from a hidden tag alone.
  'pagination-next-not-in-anchor': {
    severity: 'info',
    title: 'This page does not link to its next page with an ordinary link',
    explanation:
      'This page names its next or previous page in a way search engines do not follow: a hidden tag in the page head, or a Next button that moves on with a script. No ordinary link on this page points to that page, so search engines cannot go on from here, even if another page of the site links to it.',
    howToFix:
      'Add an ordinary link to the next and previous pages, for example numbered page links or a Next link, alongside any button.',
  },
  'pagination-unlinked': {
    severity: 'warning',
    title: 'The next page of a list is not linked from anywhere',
    explanation:
      'This page names a next or previous page that no ordinary link anywhere on the site points to. Search engines follow ordinary links, so that page, and everything listed only on it, may never be found.',
    howToFix:
      'Link to the next and previous pages with ordinary links, at least from this page.',
  },
  'pagination-canonical-to-first': {
    severity: 'warning',
    title: 'A later page of a list says the first page is its main version',
    explanation:
      'This is page two or later of a list, such as older posts or more products, and it names the first page as its main (canonical) version. Search engines may then treat it as a copy of page one and drop whatever is listed only here.',
    howToFix:
      'Make each page of the list name itself as its main version.',
  },
  'pagination-fragment-page-numbers': {
    severity: 'warning',
    title: 'Page numbers come after a # in the address',
    explanation:
      'The links to the other pages of this list put the page number after a # in the address. Search engines ignore everything after the #, so to them every page of the list is the same address, and the pages after the first are never read.',
    howToFix:
      'Give each page of the list its own address, such as ?page=2, and link to it with an ordinary link.',
  },
  'facet-no-results-200': {
    severity: 'warning',
    title: 'A filter with nothing in it still loads as a normal page',
    explanation:
      'This address is a list with filters applied, and the filters leave nothing in it, yet the server answers as if it were a normal page. Search engines can spend their visits to your site on empty filter combinations like this instead of on the pages that matter.',
    howToFix:
      'Make empty filter combinations answer as not found (404), or stop linking to filter combinations that cannot list anything.',
  },

  // ── What the crawler already computed and never reported (crawler S4) ──
  // Robots directives a page carries beyond noindex and nofollow; what changes
  // between the page the server sends and the page a browser builds (only on
  // a rendered crawl); accessibility rules a real browser measured (also only
  // on a rendered crawl), four of them ids that existed with no words and
  // gained new sources; and two about the prose. Each fires on a page of the
  // crawler's fixture corpus and stays silent on its corrected twin.
  // ── Robots directives ────────────────────────────────────────────────────
  'meta-robots-nosnippet': {
    severity: 'info',
    title: 'Search results show no text for this page',
    explanation:
      'The robots tag on this page says nosnippet, so search results show its title and address with nothing underneath, and Google will not use it as an input for its AI answers either.',
    howToFix:
      'If you only wanted a shorter snippet, replace nosnippet with max-snippet and a length. If it was not meant at all, remove nosnippet from the robots tag.',
  },
  'meta-robots-notranslate': {
    severity: 'info',
    title: 'Search engines are told not to offer a translation',
    explanation:
      'The robots tag on this page says notranslate. Someone searching in another language is not offered a translated version of it, so the page only reaches people who read the language it is written in.',
    howToFix:
      'Keep it where a translation could do harm, such as exact legal wording. Remove it where people who read other languages are customers you want.',
  },
  'meta-robots-unavailable-after': {
    severity: 'warning',
    title: 'Page is set to leave search results on a date',
    explanation:
      'The robots tag on this page says unavailable_after with a date. Once that date passes, search engines stop showing the page, even if it is still on your site. That suits an event that ends, and is a mistake on a page meant to stay findable.',
    howToFix:
      'Check the date. If this page should stay in search results, remove unavailable_after from its robots tag.',
  },
  'meta-robots-obsolete': {
    severity: 'info',
    title: 'Page carries old search-engine instructions nothing reads',
    explanation:
      'The robots tag includes noodp or noydir. Both were instructions for web directories that closed years ago, and no search engine reads them. They do no harm and do nothing.',
    howToFix: 'Remove noodp and noydir from the robots tag. No search result changes when you do.',
  },

  // ── The page's prose ─────────────────────────────────────────────────────
  'readability-difficult': {
    severity: 'info',
    title: 'Hard going for a general reader',
    explanation:
      'The main text of this page scores between 30 and 49 on the Flesch reading-ease scale: long sentences built from long words. A specialist audience may expect that; most customers reading a service or product page do not.',
    howToFix:
      'If the page is for a general audience, shorten the longest sentences and use the everyday word where one exists. Leave it where the subject needs precise terms.',
  },
  'grammar-errors': {
    severity: 'info',
    title: 'Grammar slips in the text',
    explanation:
      'The page contains a slip that is almost never correct English: "should of", "would of" or "could of" where "have" was meant, or a small word typed twice, such as "the the". Readers notice these, and they make a page look unchecked.',
    howToFix:
      'Read each one in its sentence and correct it. Only these shapes are counted, and phrases that only look like them, such as "would of course", are left out.',
  },

  // ── What changes when a browser builds the page ──────────────────────────
  'js-title-updated': {
    severity: 'info',
    title: 'The page title changes after it loads',
    explanation:
      'The title your server sends is different from the one the page shows once its scripts have run. Tools that do not run scripts, including many link previews and AI assistants, use the first; search engines that do run them use the second. The page ends up known by two names.',
    howToFix: 'Put the final title in the page your server sends, so every reader gets the same one.',
  },
  'js-description-updated': {
    severity: 'info',
    title: 'Search result description is changed by code in the browser (meta description)',
    explanation:
      'The description your server sends is different from the one the page carries once its scripts have run. Tools that do not run scripts quote the first; those that do quote the second.',
    howToFix: 'Put the final description in the page your server sends.',
  },
  'js-nofollow-only-raw': {
    severity: 'warning',
    title: 'Many crawlers still obey a don’t-follow-links rule that code removes later (nofollow)',
    explanation:
      'The page your server sends tells crawlers not to follow its links, and a script then removes that instruction. Any crawler that reads the page without running scripts obeys it and follows none of the links. One that runs scripts sees two opposite instructions and decides for itself.',
    howToFix:
      'If the links should be followed, remove nofollow from the page your server sends. If they should not, keep it in both.',
  },
  'js-dependent-links': {
    severity: 'info',
    title: 'Some links are only added by code in the browser, so some crawlers miss them',
    explanation:
      'Once its scripts run, this page links to at least one address that is not in the page your server sends. Search engines that run scripts can still find it, later; crawlers and AI assistants that do not run scripts never see it.',
    howToFix:
      'Where a link matters for search engines to find your pages, such as menus, pagination and related pages, put it in the page your server sends as an ordinary link.',
  },

  // ── Accessibility, measured in a real browser ────────────────────────────
  'a11y-aria-widget-unnamed': {
    severity: 'warning',
    title: 'A pop-up, meter or similar has no name for screen readers',
    explanation:
      'An element marked as a dialog, tree item, meter, progress bar or tooltip has nothing that names it. A screen reader announces only what kind of thing it is, such as "dialog", so the person listening cannot tell which one it is or what it is for.',
    howToFix:
      'Give each one a name: an aria-label, or an aria-labelledby that points at the visible heading or text that already describes it.',
  },
  'empty-buttons': {
    severity: 'warning',
    title: 'Buttons or links with no name',
    explanation:
      'A button, or an element built to act like a button, link or menu item, has no text or label. A screen reader announces it as "button" or "link" and nothing more, so the person listening cannot tell what it does.',
    howToFix:
      'Give every button visible text or an aria-label. For an input button, the name is its value attribute.',
  },
  'a11y-inputs-without-labels': {
    severity: 'critical',
    title: 'Form fields with no label',
    explanation:
      'A form field, or a choice in a list of options, has no name a screen reader can announce. The person listening hears "edit text", "checkbox" or "option" and nothing else, and cannot tell what it is for. This applies to ordinary inputs and to elements built to act like them.',
    howToFix:
      'For an ordinary input, select or text area, connect a visible <label> to it. For an element built to act like a field, a <label> cannot name it: point an aria-labelledby at the visible text that describes it, or give it an aria-label. A choice in a custom list takes its name from its own text, so give it text.',
  },
  'a11y-role-img-unnamed': {
    severity: 'critical',
    title: 'An image built from code has no description',
    explanation:
      'An element marked as an image, often an SVG graphic or an icon, has no text describing it. A screen reader announces an image and then has nothing to say about it.',
    howToFix:
      'Give it an aria-label describing what it shows. An SVG can also carry a <title> as its first element.',
  },
  'a11y-object-no-alt': {
    severity: 'warning',
    title: 'An embedded object has no description',
    explanation:
      'The page embeds something with an <object> element and gives no text saying what it is. A screen reader announces nothing for it.',
    howToFix:
      'Add an aria-label or title describing what it shows. If it is only a picture, use an ordinary image with alt text instead.',
  },
  'a11y-area-no-alt': {
    severity: 'warning',
    title: 'A clickable area of an image has no description',
    explanation:
      'An image map has a clickable region with no alt text. A screen reader announces a link with no name, or reads out its web address, so the person listening cannot tell where it goes.',
    howToFix: 'Give every clickable area an alt that says where it leads.',
  },
  'a11y-aria-required-attr-missing': {
    severity: 'warning',
    title: 'A custom control is missing its state',
    explanation:
      'An element built to act like a control, such as a slider or a checkbox, does not say its current value or state. A screen reader announces it with no value, or the wrong one.',
    howToFix:
      'Add the attribute that carries the state, such as aria-valuenow on a slider or aria-checked on a checkbox, and keep it up to date. Using the standard HTML control instead avoids the problem entirely.',
  },
  'a11y-aria-structure-broken': {
    severity: 'warning',
    title: 'Tabs, lists or menus built in pieces that do not fit',
    explanation:
      'Some elements only work as part of a set: a tab inside a tab list, an item inside a list, a menu item inside a menu. Here one is out of place or a container is missing its items, so a screen reader cannot say "tab 2 of 4" or move between them.',
    howToFix: 'Put each item inside the container it belongs to, and give each container its items.',
  },
  'a11y-aria-role-invalid': {
    severity: 'warning',
    title: 'Part of the page is given a screen-reader role that does not exist',
    explanation:
      'The role attribute on an element names something that is not a real role, usually a typo. Screen readers ignore it, so the element is not announced as whatever it was meant to be.',
    howToFix: 'Correct the role to one that exists, or remove the attribute.',
  },
  'a11y-aria-role-deprecated': {
    severity: 'info',
    title: 'Part of the page is given a retired screen-reader role',
    explanation:
      'The role attribute names a role the standard has deprecated, such as "directory". The standard tells authors not to use it and allows it to be removed later, so support for it cannot be relied on.',
    howToFix: 'Use the role that replaced it ("list" instead of "directory"), or remove it.',
  },
  'a11y-aria-role-not-allowed': {
    severity: 'info',
    title: 'Part of the page is given a screen-reader role that does not suit it',
    explanation:
      'An element carries a role that does not suit it, such as a heading made into a button. Some screen readers announce the role and some the element, so the same control sounds different on different devices.',
    howToFix:
      'Use the element that already does the job, such as a real <button> for a button, or a role that this element may take.',
  },
  'a11y-presentation-role-conflict': {
    severity: 'info',
    title: 'Part of the page meant to be skipped by screen readers is read anyway',
    explanation:
      'An element is marked to be ignored by assistive technology, but also carries a label or can take keyboard focus. Browsers then ignore the instruction to ignore it, and it is announced in a confusing way.',
    howToFix: 'Remove the label or the focusability, or remove the instruction to ignore the element.',
  },
  'a11y-role-text-focusable': {
    severity: 'warning',
    title: 'A link or button is announced as plain text',
    explanation:
      'A section marked to be read as plain text contains something that can be clicked or focused. People using a keyboard can land on it, but a screen reader does not say it is a link or button.',
    howToFix: 'Remove role="text" from anything that contains a link, a button or a form field.',
  },
  'a11y-label-title-only': {
    severity: 'warning',
    title: 'A form field is named only by its hover tooltip',
    explanation:
      'The only name this form field has is its tooltip. A tooltip never appears on a phone or for people using a keyboard, and not every screen reader reads it as the field’s label.',
    howToFix: 'Give the field a visible label connected to it.',
  },
  'a11y-autocomplete-invalid': {
    severity: 'warning',
    title: 'A form field has an autofill setting that does not exist',
    explanation:
      'The field’s autocomplete value is not one browsers recognise, so autofill and password managers cannot fill it in. People who rely on autofill have to type it out.',
    howToFix:
      'Use the standard value for the field, such as "email", "given-name", "postal-code" or "tel", or remove the attribute.',
  },
  'a11y-table-scope-invalid': {
    severity: 'info',
    title: 'Screen readers cannot tell which cells a table header belongs to',
    explanation:
      'The scope attribute tells a screen reader which cells a table header describes. Here it has a value that does not exist, so it is ignored and the cells are read without their header.',
    howToFix: 'Use row, col, rowgroup or colgroup, on header cells only.',
  },
  'a11y-table-headers-attr-invalid': {
    severity: 'warning',
    title: 'A table cell points at a header that is not there',
    explanation:
      'A table cell names the header cells that describe it, and one of those names does not match any header in the table. A screen reader reads the cell with no header, so a number has nothing to say what it counts.',
    howToFix: 'Correct the header id the cell refers to, or remove the attribute.',
  },
  'a11y-empty-table-header': {
    severity: 'info',
    title: 'A table header cell is empty',
    explanation:
      'A table header has no text, so a screen reader announces a blank header for every cell beneath it.',
    howToFix: 'Give the header text (it can be visually hidden), or make it an ordinary cell if it is not a header.',
  },
  'a11y-table-duplicate-name': {
    severity: 'info',
    title: 'A table’s summary repeats its caption',
    explanation:
      'The table’s summary and its caption say the same thing, so a screen reader reads it twice and learns nothing more.',
    howToFix: 'Remove the summary, or use it to explain how the table is laid out.',
  },
  'a11y-broken-list': {
    severity: 'info',
    title: 'A list is built incorrectly',
    explanation:
      'A list contains things that do not belong in it, or list items sit outside any list. This includes definition lists, where terms and their definitions must sit together. A screen reader then cannot announce "list of 5 items" or keep each definition with its term.',
    howToFix:
      'Keep only list items inside <ul> and <ol>, only terms and definitions inside <dl>, and every item inside its list.',
  },
  'a11y-blink': {
    severity: 'warning',
    title: 'The page contains blinking text',
    explanation:
      'The page contains a <blink> element. Blinking text cannot be paused and can be impossible to read for some people. Most browsers no longer make it blink, but it is still in the page.',
    howToFix: 'Remove the <blink> element and use ordinary emphasis instead.',
  },
  'a11y-element-lang-invalid': {
    severity: 'warning',
    title: 'Part of the page names a language that does not exist',
    explanation:
      'A passage on the page is marked with a language code that is not valid. Screen readers use that code to choose which voice reads the passage aloud, so it may be read in the wrong one.',
    howToFix: 'Use a valid language code, such as "fr" or "es", or remove the attribute.',
  },
  'a11y-html-xml-lang-mismatch': {
    severity: 'info',
    title: 'The page names two different languages for itself',
    explanation:
      'The top of the page declares one language in its lang attribute and a different one in xml:lang. A screen reader has to choose one and may choose the wrong voice.',
    howToFix: 'Remove xml:lang, or make it name the same language as lang.',
  },

  // ── Soft 404s (crawler S9) ──────────────────────────────────────────────
  // The crawler asks for one address per section of the site that cannot
  // exist, and compares what comes back with the pages it crawled. A page
  // that sits behind a bot check is never judged, so it never gets these.
  'soft-404': {
    severity: 'warning',
    title: 'A page says “not found” but tells search engines it exists',
    explanation:
      'This address answers like a working page, but what it shows is a not-found page: either the same page the site shows for an address that does not exist, or a page titled as missing with very little on it compared with the rest of the site. Google treats a page like this as missing anyway and lists it as a soft 404 in Search Console.',
    howToFix:
      'If the page is gone, make the address answer “not found” (status 404), or “gone” (410) if it was removed on purpose, or redirect it to the page that replaced it. If the page should exist, give it the content its title promises.',
  },
  'nonexistent-url-returns-200': {
    severity: 'warning',
    title: 'Addresses that do not exist show a page instead of “not found”',
    explanation:
      'The crawl asked the site for an address that cannot exist, and the site answered with an ordinary page instead of saying “not found”. Every mistyped link, deleted page and guessed address then looks like a real page to search engines, which spend their visits on them and can list them as copies of the not-found page.',
    howToFix:
      'Set the site to answer an unknown address with “not found” (status 404). The not-found page visitors see can stay exactly as it is: only the status it is sent with changes.',
  },
};
