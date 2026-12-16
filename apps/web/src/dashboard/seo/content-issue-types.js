/**
 * CONTENT — does each page say what it is, well? (crawler S48)
 *
 * The crawler's score research puts every finding in one of four pillars, and
 * Content is the one about a page's own words and labels: its title and meta
 * description, its headings, its text, its images' alt text, its structured
 * data, the card a share of it shows, and the wording and number of its
 * links. Crawler S48 took every Content type its fixture harness had not yet
 * proved and either proved it — a corpus page where it fires, one where it
 * stays silent, and the finding read back out of the crawler's database through
 * both of its entry points — or cut it from the catalogue. Three were cut;
 * every other Content type is proved, and this file is the words for the
 * thirty-three that had none: the thirty-two S48 proved, and
 * double-escaped-entities, which crawler S11 proved and nobody had written.
 *
 * THREE TABLES, SPLIT OUT OF THEIR USUAL HOMES BY THE 500-LINE CEILING
 * `seo-layout-guard.test.ts` holds this folder to:
 *
 *   CONTENT_ISSUE_TYPES   what it is, why it matters, how to fix it — the shape
 *                         of `crawler-issue-types.js`, read through
 *                         `describeIssue` — for 32 of the 33 ids that had no
 *                         row; the 33rd, multiple-h1, is below.
 *   CONTENT_ROWS          the 33 ids' Impact class and check kind — the shape of
 *                         `WRITTEN` in `copy-table.js`, which spreads it in
 *                         through `pillar-rows.js`.
 *   UPSTREAM_CORRECTIONS  the crawler's words for six ids whose open-seo words
 *                         `audit-issues.js` keeps verbatim (see below).
 *
 * The fixes are generic: a tag, a heading or a sentence to change, never a step
 * in one particular CMS.
 */

export const CONTENT_ISSUE_TYPES = {
  // ── Titles and descriptions ──────────────────────────────────────────────
  'multiple-titles': {
    severity: 'warning',
    title: 'More than one page title',
    explanation:
      'The page has two or more title tags. Browsers and search engines each show only one, and which one they take is not something the page controls.',
    howToFix: 'Keep one title tag, in the head, and remove the others.',
  },
  'title-outside-head': {
    severity: 'critical',
    title: 'Page title is in the wrong part of the page’s code (outside the head tag)',
    explanation:
      'The page’s only title tag is in the body, not in the head where it belongs. Tools that read titles from the head find none, so the page can be listed with no title or with one made up from its text.',
    howToFix: 'Move the title tag into the head.',
  },
  'title-same-as-h1': {
    severity: 'info',
    title: 'Title repeats the main heading',
    explanation:
      'The title and the page’s main heading are word for word the same. That is not an error, but the title is what a search result shows and the heading is what a visitor sees after the click, so they can do different jobs.',
    howToFix: 'Consider a title written for the search result, with the main heading kept for the page itself.',
  },
  'multiple-descriptions': {
    severity: 'warning',
    title: 'Page has more than one search result description (meta description)',
    explanation:
      'The page carries two or more meta descriptions. A search engine uses at most one, and which one it picks is not something the page controls.',
    howToFix: 'Keep one meta description and remove the others.',
  },
  'description-outside-head': {
    severity: 'warning',
    title: 'Search result description is in a part of the code Google ignores (meta description)',
    explanation:
      'The page’s meta description is in the body, not in the head. Meta tags belong in the head, and tools that read them there find none on this page.',
    howToFix: 'Move the meta description into the head.',
  },

  // ── Headings ─────────────────────────────────────────────────────────────
  // (multiple-h1's words are in UPSTREAM_CORRECTIONS: open-seo has the id.)
  'h1-too-long': {
    severity: 'info',
    title: 'Main heading over 70 characters',
    explanation:
      'The h1 runs to more than 70 characters. A main heading that long usually says what the page is and then keeps going, which makes it harder to take in at a glance.',
    howToFix: 'Shorten the h1 to what the page is, and move the rest into the first paragraph.',
  },
  'h1-duplicate': {
    severity: 'info',
    title: 'Same main heading as another page',
    explanation:
      'This page’s h1 is word for word the h1 of another page on the site, and neither names the other as its main version. Two pages with the same heading are harder for visitors and search engines to tell apart.',
    howToFix: 'Give each page a main heading that says what is different about it.',
  },
  'h1-has-alt-text': {
    severity: 'warning',
    title: 'Main heading includes an image’s text description (alt text in the H1)',
    explanation:
      'The h1 contains an image with alt text, so the image’s description becomes part of the main heading. Some tools read alt text as heading text and some do not, so the main heading can read differently to different readers.',
    howToFix:
      'Write the main heading as text. If an image only decorates it, give the image an empty alt (alt="") so it adds nothing to the heading.',
  },
  'heading-hierarchy-broken': {
    severity: 'warning',
    title: 'Headings skip a level',
    explanation:
      'A heading is two or more levels below the one before it, an h2 followed by an h4 for example. People using screen readers move around a page by its headings, and a missing level leaves them guessing where a section belongs.',
    howToFix: 'Use the next level down for each subsection: h1, then h2, then h3.',
  },
  'missing-h2': {
    severity: 'info',
    title: 'Long page with no section headings',
    explanation:
      'The page has more than 300 words and no h2 heading. With nothing to break it up, a visitor has to read from the top to find the part they want.',
    howToFix: 'Split the text into sections, each under an h2 that names what it covers.',
  },
  'h2-too-long': {
    severity: 'info',
    title: 'Section heading over 70 characters',
    explanation:
      'An h2 heading runs to more than 70 characters, which makes the page’s outline slow to scan.',
    howToFix: 'Shorten the heading to the name of the section.',
  },
  'h2-duplicate': {
    severity: 'info',
    title: 'Two sections with the same heading',
    explanation:
      'Two or more h2 headings on this page say exactly the same thing, so the page’s outline names different sections the same way.',
    howToFix: 'Give each section a heading that says how it differs from the others.',
  },
  'h2-multiple': {
    severity: 'info',
    title: 'More than twenty section headings',
    explanation:
      'The page has more than twenty h2 headings. A run that long often means the page covers several subjects, or that some of the sections belong under others.',
    howToFix: 'Group related sections under fewer h2 headings, or split the page in two.',
  },

  // ── The words on the page ────────────────────────────────────────────────
  'double-escaped-entities': {
    severity: 'warning',
    title: 'Symbols that show as code',
    explanation:
      'The page’s HTML escapes some characters twice, so visitors see the code instead of the character: "&amp;" where an ampersand belongs, for example. It usually comes from a template escaping text that was already escaped, and it reaches the title and description a search result shows.',
    howToFix:
      'Find where the template escapes text a second time, and escape it once. Check the title and meta description first, because they are what search results show.',
  },
  'lorem-ipsum': {
    severity: 'warning',
    title: 'Placeholder text left on the page',
    explanation:
      'The page contains "lorem ipsum", the placeholder text page templates come with. It was meant to be replaced before the page went live, and visitors and search engines are reading it.',
    howToFix: 'Replace the placeholder with the page’s real text, or remove it.',
  },
  'spelling-errors': {
    severity: 'info',
    title: 'Misspelled words',
    explanation:
      'The page uses words the crawler holds as common misspellings, such as "seperate" for "separate". Only English text is checked, against a list of known mistakes rather than a full dictionary, so a page with no issue may still have others.',
    howToFix: 'Correct the words the page detail lists.',
  },
  'semantically-similar': {
    severity: 'info',
    title: 'Pages that say much the same thing',
    explanation:
      'The words on this page are very close to the words on another page of the site, and neither names the other as its main version. Search engines may treat the two as one page and show only one of them.',
    howToFix: 'Make each page about something different, or merge them and redirect the one you remove.',
  },
  'declared-language-mismatch': {
    severity: 'warning',
    title: 'Title, heading or description in another language',
    explanation:
      'The page says it is in one language, and at least one of its title, main heading or meta description is clearly in another — the shape of a translated copy published before it was translated. It is raised only where there is enough text to tell.',
    howToFix: 'Translate the page, or set its language (the lang attribute on its html tag) to the language it is written in.',
  },

  // ── Images ───────────────────────────────────────────────────────────────
  'alt-text-over-100': {
    severity: 'info',
    title: 'An image’s text description is over 100 characters (alt text)',
    explanation:
      'An image’s alt text runs to more than 100 characters. A screen reader reads all of it before moving on, and a description that long is usually more than the picture needs.',
    howToFix: 'Describe what the image shows in a short phrase, and put anything longer in the text beside it.',
  },

  // ── Structured data ──────────────────────────────────────────────────────
  'structured-data-recommended-missing': {
    severity: 'info',
    title: 'Search result details lack parts Google recommends (structured data)',
    explanation:
      'The structured data is valid, and leaves out properties Google’s documentation recommends for this kind of result, such as an image, a brand or dates. The result can still show; with them it can show more. The crawler checks against that documentation as it read it on a recorded day.',
    howToFix: 'Add the properties the page detail names where the page can honestly supply them, and leave them out where it cannot.',
  },
  'structured-data-dangling-reference': {
    severity: 'warning',
    title: 'Search result details point at a missing part (structured data)',
    explanation:
      'A part of the page’s structured data points at another part by its identifier (@id), and no part of the page has that identifier, so the link leads nowhere and what it was meant to say is lost.',
    howToFix: 'Add the missing part with that @id, or change the reference to an @id the page does define.',
  },
  'entity-reference-target-missing': {
    severity: 'warning',
    title: 'A link in the search result details leads to a page that no longer exists (structured data)',
    explanation:
      'The structured data names an address as the page, profile or record of something it describes — an organisation, a product, a person — through url, sameAs or @id, and that address answers "not found", or its domain does not exist. Search engines use those links to connect the page to the right thing.',
    howToFix: 'Point each url, sameAs and @id at an address that works, or remove the ones that no longer exist.',
  },
  'entity-image-target-missing': {
    severity: 'warning',
    title: 'A logo or image in the search result details is gone (structured data)',
    explanation:
      'The structured data names a logo or an image, and that address answers "not found", or its domain does not exist, so a search result that would show the picture has none to show.',
    howToFix: 'Point the logo or image at a picture that loads, or remove the property.',
  },

  // ── The share card ───────────────────────────────────────────────────────
  'missing-social-meta': {
    severity: 'info',
    title: 'Share card incomplete',
    explanation:
      'Some of the tags that build the card a link shows when it is shared are missing (og:title, og:description, og:image, og:url, og:type, and the four twitter: tags). Without a title, description and image, a shared link shows as a bare address. The twitter: tags matter less, because most apps fall back to the og: ones.',
    howToFix: 'Add the missing tags to the head, using the page’s own title, description and main image.',
  },
  'og-title-too-long': {
    severity: 'info',
    title: 'Share card title over 60 characters',
    explanation:
      'The og:title is more than 60 characters. Apps show a share card’s title on a line or two and cut what does not fit, so the end of this one is often not seen.',
    howToFix: 'Shorten the og:title, and put the words that matter most at the start.',
  },
  'og-description-too-long': {
    severity: 'info',
    title: 'Share card description over 200 characters',
    explanation:
      'The og:description is more than 200 characters. Apps show a few lines of it on a share card and cut the rest.',
    howToFix: 'Shorten the og:description to a sentence or two.',
  },
  'og-declared-with-name': {
    severity: 'info',
    title: 'Share card details written the wrong way (Open Graph)',
    explanation:
      'The page’s og: tags are written name="og:title" rather than property="og:title". The common share apps accept either, so nothing is broken today, but the Open Graph format asks for property=, and a strict reader of it sees no card at all.',
    howToFix: 'Change name= to property= on the og: tags. Their values stay as they are.',
  },
  'duplicate-social-meta': {
    severity: 'warning',
    title: 'Share cards that repeat across pages',
    explanation:
      'Part of this page’s share card — its og:title or og:description, or the twitter: equivalent — is word for word the same as on other pages, so shares of different pages show the same title or the same summary.',
    howToFix: 'Build each page’s share tags from its own title and description.',
  },

  // ── The words and number of a page's links ───────────────────────────────
  'links-without-anchor-text': {
    severity: 'warning',
    title: 'Links with nothing to say',
    explanation:
      'The page has links with no text, no image description and no label, so a screen reader announces each one as just "link", and a search engine learns nothing from it about the page it leads to.',
    howToFix: 'Give each link words that say where it goes, or a label (aria-label) if it is an icon.',
  },
  'non-descriptive-anchor-text': {
    severity: 'info',
    title: 'Links that say "click here"',
    explanation:
      'Some links say only "click here", "read more" or the like. Heard on their own, as people using screen readers often hear links, they say nothing about where they go. Only English link text is checked.',
    howToFix: 'Make the linked words name the destination, for example "see our class times".',
  },
  'high-external-outlinks': {
    severity: 'info',
    title: 'More than 100 links to other sites',
    explanation:
      'The page links to more than 100 different pages on other websites. That is normal for a directory, and on any other page it is worth checking that every one is still wanted.',
    howToFix: 'Check that the links to other sites are all needed, and remove the ones that are not.',
  },
  'high-internal-outlinks': {
    severity: 'info',
    title: 'More than 200 links on one page',
    explanation:
      'The page links to more than 200 different pages on the same site. Links that jump to a part of the same page are not counted. In a list that long, the links that matter are hard for a visitor to find.',
    howToFix: 'Keep the links visitors use, and move long lists to pages of their own.',
  },
};

/**
 * Each new id's `[Impact class, check kind]`, spread into `WRITTEN` through
 * `pillar-rows.js`. A FACT is read off one page, or off two pages compared
 * word for word; a THRESHOLD compares a measurement with a limit (a length, a
 * count, a similarity score) and shows only once the crawler's harness has
 * proved it — see `HARNESS_SCORED`; a JUDGEMENT reads what language words are
 * in.
 */
export const CONTENT_ROWS = {
  'multiple-titles': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'title-outside-head': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'title-same-as-h1': ['hygiene', 'fact'],
  'multiple-descriptions': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'description-outside-head': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'multiple-h1': ['hygiene', 'fact'],
  'h1-too-long': ['hygiene', 'threshold'],
  'h1-duplicate': ['hygiene', 'fact'],
  'h1-has-alt-text': ['hygiene', 'fact'],
  'heading-hierarchy-broken': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'missing-h2': ['hygiene', 'threshold'],
  'h2-too-long': ['hygiene', 'threshold'],
  'h2-duplicate': ['hygiene', 'fact'],
  'h2-multiple': ['hygiene', 'threshold'],
  // Proved by crawler S11; it reached this table from the snapshot with no words.
  'double-escaped-entities': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'lorem-ipsum': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'spelling-errors': ['hygiene', 'fact'],
  'semantically-similar': ['hygiene', 'threshold'],
  'declared-language-mismatch': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'alt-text-over-100': ['hygiene', 'threshold'],
  'structured-data-recommended-missing': ['hygiene', 'fact'],
  'structured-data-dangling-reference': ['hygiene', 'fact'],
  'entity-reference-target-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'entity-image-target-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'missing-social-meta': ['hygiene', 'fact'],
  'og-title-too-long': ['hygiene', 'threshold'],
  'og-description-too-long': ['hygiene', 'threshold'],
  'og-declared-with-name': ['hygiene', 'fact'],
  'duplicate-social-meta': ['hygiene', 'fact'],
  'links-without-anchor-text': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'non-descriptive-anchor-text': ['hygiene', 'fact'],
  'high-external-outlinks': ['hygiene', 'threshold'],
  'high-internal-outlinks': ['hygiene', 'threshold'],
};

/**
 * THE CRAWLER'S WORDS FOR SIX IDS WHOSE UPSTREAM WORDS DESCRIBE ANOTHER CHECK.
 *
 * `audit-issues.js` keeps open-seo's dictionary verbatim, and for these six
 * its words name a different threshold from the crawler's, or claim what
 * nobody here can show: a short title is "under ~10 characters" there (the
 * crawler fires under 30, or under about 200 px of rendered width), the two
 * lengths name characters only (the crawler also measures width), thin content
 * is "very little visible text" that "rarely ranks" (the crawler counts fewer
 * than 300 words), and a second h1 "dilutes the main-topic signal", which
 * Google says it does not. S48 opens all six, so an owner reads these.
 *
 * Spread into `describeIssue`'s registry IMMEDIATELY after AUDIT_ISSUE_TYPES,
 * and only there: an explicit correction of that one table, not an override
 * by position. `seo-copy-table-content.test.ts` holds every other pair of
 * descriptor tables to disjoint keys, so no other spread can replace words.
 */
export const UPSTREAM_CORRECTIONS = {
  'title-too-short': {
    severity: 'info',
    title: 'Page title is too short to say what the page is',
    explanation:
      'The title is under 30 characters, or narrower than about 200 pixels by our estimate of how a result sets it. Google publishes no length limit, so 30 characters is common guidance, not Google’s rule. A title that short rarely says what the page offers.',
    howToFix: 'Write a descriptive title that says what the page offers; about 30 to 60 characters is the common guidance.',
  },
  'title-too-long': {
    severity: 'info',
    title: 'Page title is too long to show in full in search results',
    explanation:
      'The title is over 60 characters, or wider than about 561 pixels by our estimate of how a result sets it. Google publishes no length limit on titles; it cuts the title in a result as needed to fit the screen, so the end of a long one is often not shown. 60 characters is common guidance, not Google’s rule.',
    howToFix: 'Shorten the title, and put the words that matter most at the start.',
  },
  'meta-description-too-short': {
    severity: 'info',
    title: 'Search result description is too short (meta description)',
    explanation:
      'The meta description is under 70 characters, or narrower than about 400 pixels by our estimate of how a result sets it. Google publishes no length limit, so 70 characters is common guidance, not Google’s rule. A description that short rarely sums up the page, and Google may show text taken from the page instead.',
    howToFix: 'Write a description that sums up the page and gives a reason to visit; about 70 to 160 characters is the common guidance.',
  },
  'meta-description-too-long': {
    severity: 'info',
    title: 'Search result description is too long (meta description)',
    explanation:
      'The meta description is over 160 characters, or wider than about 985 pixels by our estimate of how a result sets it. Google publishes no length limit on descriptions; it cuts the snippet as needed to fit the screen, so the end of a long one is often not shown. 160 characters is common guidance, not Google’s rule.',
    howToFix: 'Shorten the description, and put the main point in its first sentence.',
  },
  'multiple-h1': {
    severity: 'warning',
    title: 'More than one main heading',
    explanation:
      'The page has two or more h1 headings. Search engines handle that, but each h1 claims to be the title of the whole page, so a screen reader’s list of headings and an outline of the page start in two places.',
    howToFix: 'Keep one h1 for what the page is about, and make the others h2 headings.',
  },
  'thin-content': {
    severity: 'warning',
    title: 'Page has very little text (thin content)',
    explanation:
      'The page has fewer than 300 words of visible text. That is not wrong for every page — a contact page needs few words — but a page meant to explain or sell something usually has more to say, and a short page gives a search engine little to match a search to.',
    howToFix:
      'Add what a visitor would need to know, merge the page into a fuller one, or keep it out of search (noindex) if it is not meant to be found.',
  },
};
