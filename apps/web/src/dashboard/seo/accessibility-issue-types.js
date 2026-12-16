/**
 * EXPERIENCE: ACCESSIBILITY — can a screen reader or a keyboard use the page?
 * (crawler S49)
 *
 * The other half of the Experience words, split from
 * `experience-issue-types.js` by the 500-line ceiling. Every id here is proved
 * on the crawler's fixture corpus: a page where it fires, one where it stays
 * silent, and the finding read back out of the crawler's database through
 * both of its entry points. Some are decided from the markup alone; the rest
 * (a colour, a layout, what a browser hides) only on a crawl that renders the
 * page in a browser. Their classes are in `ACCESSIBILITY_ROWS`, below.
 *
 * Why it matters is said for people first: a screen reader, a keyboard, a
 * phone zoomed in. A page an assistive tool cannot read is also a page an AI
 * agent driving a browser reads badly, which is where it says so.
 */

export const ACCESSIBILITY_ISSUE_TYPES = {
  // ── Landmarks and a way past the navigation ──────────────────────────────
  'a11y-no-main-landmark': {
    severity: 'warning',
    title: 'No main landmark',
    explanation:
      'The page has no <main> element (or role="main"). People using a screen reader jump straight to the main content with one key, and on this page there is nowhere for that key to go.',
    howToFix: 'Wrap the page’s main content in one <main> element.',
  },
  'a11y-multiple-main-landmarks': {
    severity: 'warning',
    title: 'More than one main landmark',
    explanation:
      'The page has two or more <main> elements, so "skip to main content" has two places to go and a screen reader cannot tell which is the page’s content.',
    howToFix: 'Keep one <main> and change the others to a <section> or a <div>.',
  },
  'a11y-duplicate-landmarks': {
    severity: 'info',
    title: 'Two banners, two footers, or landmarks with one name',
    explanation:
      'The page has two page-level banners (<header>) or two page-level footers, where a page has one of each, or two landmarks of one kind with the same name, such as two navigation menus. A screen reader’s landmark list then reads the same name twice.',
    howToFix: 'Keep one page-level header and footer, and give each navigation menu its own aria-label.',
  },
  'a11y-landmark-not-top-level': {
    severity: 'info',
    title: 'Landmark nested inside another',
    explanation:
      'The page’s banner, main or footer landmark sits inside another landmark, so a screen reader moving between landmarks finds it in the wrong place.',
    howToFix: 'Move the header, main and footer so they sit side by side at the top level of the page.',
  },
  'a11y-content-outside-landmark': {
    severity: 'warning',
    title: 'Content outside every landmark',
    explanation:
      'Some of the page’s text sits outside its header, main, navigation and footer. Someone moving from landmark to landmark with a screen reader skips it entirely.',
    howToFix: 'Move the text into the landmark it belongs to, usually <main> or the footer.',
  },
  'a11y-no-skip-link': {
    severity: 'info',
    title: 'No way to skip to the content',
    explanation:
      'The page has links but no heading, no main landmark and no link within the page, so someone using a keyboard or a screen reader has to go through every link at the top before reaching the content.',
    howToFix:
      'Any one of these is enough: wrap the content in <main>, give it a heading, or add a "Skip to content" link as the first link on the page.',
  },
  'a11y-frame-missing-title': {
    severity: 'warning',
    title: 'An embedded frame has no title for screen readers (iframe)',
    explanation:
      'The page has a frame or an iframe with no title attribute, so a screen reader announces only that there is a frame, not what is in it.',
    howToFix: 'Give each frame and iframe a short title that says what it holds, such as title="Map of the shop".',
  },

  // ── Keyboard and focus ───────────────────────────────────────────────────
  'a11y-positive-tabindex': {
    severity: 'warning',
    title: 'Tab order changed with a positive tabindex',
    explanation:
      'An element on the page has a tabindex above 0, which moves it ahead of everything else when someone presses Tab. People using a keyboard then jump around the page in an order that no longer matches what they see.',
    howToFix: 'Remove the positive tabindex, or set it to 0, and put elements in the order they should be reached.',
  },
  'accesskey-not-unique': {
    severity: 'warning',
    title: 'One shortcut key for two things',
    explanation:
      'Two elements on the page share the same accesskey, so the keyboard shortcut reaches only one of them, and which one depends on the browser.',
    howToFix: 'Give each accesskey a different letter, or remove the ones nobody needs.',
  },
  'a11y-scrollable-region-not-focusable': {
    severity: 'warning',
    title: 'Scrolling box a keyboard cannot reach',
    explanation:
      'A box on the page scrolls, and nothing in it can take keyboard focus, so someone using only a keyboard cannot scroll it to read the rest of its content.',
    howToFix: 'Give the box tabindex="0" and a name (aria-label), or put a link or control inside it.',
  },
  'a11y-aria-hidden-focusable': {
    severity: 'warning',
    title: 'Part of the page hidden from screen readers can still be reached with the keyboard',
    explanation:
      'Part of the page is hidden from screen readers with aria-hidden, yet a link or control inside it can still take keyboard focus. Someone using a keyboard lands on something a screen reader says nothing about.',
    howToFix: 'Remove the focusable element from the hidden part, give it tabindex="-1", or drop the aria-hidden.',
  },
  'a11y-aria-hidden-body': {
    severity: 'critical',
    title: 'Whole page hidden from screen readers',
    explanation:
      'The page’s body carries aria-hidden="true", which hides everything on it from screen readers while it stays on screen. To someone using a screen reader the page is empty.',
    howToFix: 'Remove aria-hidden from the body element.',
  },
  'a11y-nested-interactive': {
    severity: 'warning',
    title: 'A control inside another control',
    explanation:
      'A link or control sits inside a button or another control. A screen reader may announce only the outer one, and which of the two a click or a key press reaches depends on the browser.',
    howToFix: 'Keep the two controls side by side rather than one inside the other.',
  },

  // ── Names and text ───────────────────────────────────────────────────────
  'duplicate-ids': {
    severity: 'warning',
    title: 'One id used twice',
    explanation:
      'Two elements on the page share the same id. A label, a link or an ARIA reference that points at that id can reach only one of them, so a field can lose its label or a description its target.',
    howToFix: 'Give every element its own id.',
  },
  'a11y-image-button-no-alt': {
    severity: 'critical',
    title: 'Image button with no text',
    explanation:
      'A button drawn as a picture (<input type="image">) has no alt text, so a screen reader announces a button with no name and the form cannot be sent without sight.',
    howToFix: 'Give the image button alt text that says what it does, such as alt="Search".',
  },
  'a11y-empty-heading': {
    severity: 'warning',
    title: 'Empty heading',
    explanation:
      'A heading on the page has no text. People using a screen reader move around a page by its headings, and this one shows up in their list as a blank entry.',
    howToFix: 'Give the heading text, or remove it.',
  },
  'a11y-summary-unnamed': {
    severity: 'warning',
    title: 'Fold-out section with no name',
    explanation:
      'A details section’s summary — the line that opens it — is empty, so a screen reader announces a control with no name and nobody can tell what opening it will show.',
    howToFix: 'Write the summary text, such as <summary>Opening times</summary>.',
  },
  'a11y-redundant-alt': {
    severity: 'info',
    title: 'Picture repeats the text beside it',
    explanation:
      'A picture’s alt text says exactly what the text next to it says, so a screen reader reads the same words twice.',
    howToFix: 'Set the picture’s alt to "" if it only repeats the text, or describe what it adds.',
  },
  'a11y-invalid-aria': {
    severity: 'warning',
    title: 'Screen-reader settings on part of the page are not valid (ARIA)',
    explanation:
      'An element carries an ARIA attribute it may not have, or one with a value the attribute does not take (such as aria-pressed="yes"). Assistive technology cannot tell the element’s state, and ignores or misreads it.',
    howToFix: 'Use the values the attribute allows (aria-pressed takes true, false or mixed), and remove attributes the element’s role does not support.',
  },

  // ── Seeing it ────────────────────────────────────────────────────────────
  'a11y-low-contrast': {
    severity: 'warning',
    title: 'Text too faint against its background',
    explanation:
      'Some text on the page has less contrast with its background than 4.5 to 1 (3 to 1 for large text), the minimum WCAG sets so that people with low vision can read it.',
    howToFix: 'Darken the text or lighten the background until the contrast reaches 4.5 to 1.',
  },
  'a11y-link-not-distinguishable': {
    severity: 'warning',
    title: 'Link told apart only by a faint colour',
    explanation:
      'A link inside a paragraph has no underline and a colour barely different from the text around it, so people who see colour differently cannot tell it is a link.',
    howToFix: 'Underline links that sit inside text, or make their colour contrast 3 to 1 with the text and mark them some other way on focus.',
  },
  'a11y-inline-spacing-important': {
    severity: 'info',
    title: 'Text spacing locked with !important',
    explanation:
      'A paragraph sets its letter, word or line spacing inline with !important, so people who widen text spacing to read more easily cannot change it there.',
    howToFix: 'Set the spacing in the stylesheet without !important, or remove it.',
  },
  'a11y-viewport-zoom-limited': {
    severity: 'warning',
    title: 'Zoom limited to less than five times',
    explanation:
      'The page’s viewport tag sets a maximum-scale under 5, so someone on a phone who needs the text much larger cannot zoom in far enough.',
    howToFix: 'Remove maximum-scale from the viewport tag, or set it to 5 or more.',
  },
  'table-missing-headers': {
    severity: 'info',
    title: 'Table with no header cells',
    explanation:
      'A table of at least two rows and two columns has no header cells and no caption, so a screen reader reads it as a grid of values with no way to say which column a value belongs to. It may be a table used for layout.',
    howToFix: 'If it holds data, add <th> cells and a <caption>; if it lays out the page, mark it role="presentation" or use CSS instead.',
  },

  // ── Language (proved by crawler S10) ─────────────────────────────────────
  'missing-lang-attr': {
    severity: 'info',
    title: 'Page language not declared',
    explanation:
      'The page’s html element has no lang attribute, so screen readers pronounce it with whatever voice the reader has set, and translation tools have to guess its language.',
    howToFix: 'Add the page’s language to the html element, such as <html lang="en">.',
  },
  'lang-attr-invalid': {
    severity: 'info',
    title: 'Page language not a valid code',
    explanation:
      'The page’s lang attribute is not a valid language code, so screen readers and translation tools cannot use it and fall back to a guess.',
    howToFix: 'Use a standard language code, such as lang="en" or lang="en-GB".',
  },
};

/** Impact class and check kind for the ids above, in the shape of `WRITTEN`
 *  in copy-table.js; `pillar-rows.js` spreads them in beside EXPERIENCE_ROWS.
 *  A contrast ratio and a zoom factor are THRESHOLDS: each shows only once the
 *  crawler's harness has proved it (`HARNESS_SCORED`). */
export const ACCESSIBILITY_ROWS = {
  'a11y-no-main-landmark': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-multiple-main-landmarks': ['hygiene', 'fact'],
  'a11y-duplicate-landmarks': ['hygiene', 'fact'],
  'a11y-landmark-not-top-level': ['hygiene', 'fact'],
  'a11y-content-outside-landmark': ['hygiene', 'fact'],
  'a11y-no-skip-link': ['hygiene', 'fact'],
  'a11y-frame-missing-title': ['hygiene', 'fact'],
  'a11y-positive-tabindex': ['hygiene', 'fact'],
  'accesskey-not-unique': ['hygiene', 'fact'],
  'a11y-scrollable-region-not-focusable': ['hygiene', 'fact'],
  'a11y-aria-hidden-focusable': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-aria-hidden-body': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-nested-interactive': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'duplicate-ids': ['hygiene', 'fact'],
  'a11y-image-button-no-alt': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-empty-heading': ['hygiene', 'fact'],
  'a11y-summary-unnamed': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-redundant-alt': ['hygiene', 'fact'],
  'a11y-invalid-aria': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-low-contrast': ['hygiene', 'threshold'],
  'a11y-link-not-distinguishable': ['hygiene', 'threshold'],
  'a11y-inline-spacing-important': ['hygiene', 'fact'],
  'a11y-viewport-zoom-limited': ['hygiene', 'threshold'],
  'table-missing-headers': ['hygiene', 'fact'],
  'missing-lang-attr': ['hygiene', 'fact'],
  'lang-attr-invalid': ['hygiene', 'fact'],
};
