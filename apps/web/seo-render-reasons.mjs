/**
 * THE CRAWLER'S REASON CODES FOR LOADING A PAGE IN A BROWSER, OR NOT (S19).
 *
 * The crawler loads the first two pages of every page layout in a browser and
 * compares what the browser built with what the server sent. A layout that
 * comes out materially different is loaded in a browser on every page; one
 * that comes out the same is read as the server sent it from then on. The
 * owner's rendering setting overrides both. Each page arrives with the
 * crawler's code; these are the words, kept here so the room — not the
 * crawler — owns what an owner reads.
 *
 * `short` is what fits in a table cell; `sentence` says why. A code this build
 * does not know reads as not recorded rather than as a guess.
 */
export const RENDER_REASONS = {
  on: { loaded: true, short: 'loaded', sentence: 'Loaded in a browser: rendering is switched on for every page of this site.' },
  sample: {
    loaded: true,
    short: 'loaded (sample)',
    sentence: 'Loaded in a browser as one of the first pages of its layout, to see whether scripts change it.',
  },
  'template-differs': {
    loaded: true,
    short: 'loaded (layout changes)',
    sentence:
      'Loaded in a browser because an earlier page with the same layout came out materially different once its scripts ran.',
  },
  'template-same': {
    loaded: false,
    short: 'read as sent',
    sentence:
      'Read as the server sent it: the first pages with the same layout that could be compared came out the same once their scripts ran.',
  },
  'template-unjudged': {
    loaded: false,
    short: 'read as sent (not compared)',
    sentence:
      'Read as the server sent it: the first pages with the same layout loaded in a browser, but could not be compared with what the server sent.',
  },
  off: { loaded: false, short: 'read as sent (off)', sentence: 'Read as the server sent it: rendering is switched off for this crawl.' },
  'render-failed': {
    loaded: false,
    short: 'read as sent (browser failed)',
    sentence: 'Read as the server sent it: the browser could not load this page.',
  },
  'template-unrendered': {
    loaded: false,
    short: 'read as sent (layout failed)',
    sentence:
      'Read as the server sent it: the browser could not load the first pages with the same layout, so it was not tried again.',
  },
  'crawl-stopped': {
    loaded: false,
    short: 'read as sent (crawl stopped)',
    sentence: 'Read as the server sent it: the crawl stopped before the browser reached this page.',
  },
  'no-document': { loaded: false, short: 'not a page', sentence: 'Nothing to load: this row is a redirect, a file or an error, not a page.' },
  'body-too-large': {
    loaded: false,
    short: 'read as sent (too large)',
    sentence: 'Read as the server sent it, up to the most the crawler reads of one page: a browser would load all of it, so none did.',
  },
  'logged-in': {
    loaded: false,
    short: 'read as sent (signed in)',
    sentence: 'Read as the server sent it: this crawl signs in to the site, and a browser would load it without that sign-in.',
  },
  // CVL-461 S27 (spider SPIDER_RENDER_LINKS_DISCOVERY_ONLY): a layout whose scripts only add links.
  'template-links': {
    loaded: true,
    short: 'loaded (to find links)',
    sentence: 'Loaded in a browser to find links: an earlier page with the same layout gained links once its scripts ran, and no other change we check for.',
  },
  'template-links-done': {
    loaded: false,
    short: 'read as sent (links found)',
    sentence: 'Read as the server sent it: pages with the same layout gain only links from scripts, and the last pages loaded in a browser found no new address.',
  },
};

/** The door's answer for one row (XLSX cell, cvl_page_content): the sentence, a code without words as sent, or
 *  undefined when the crawl recorded none (the key is then left out). */
export function renderedBecause(reason) {
  if (typeof reason !== 'string' || reason === '') return undefined;
  return renderSentence(reason) ?? reason;
}

/** The sentence for one reason code, or null for a code this build does not know (never a guess). */
export function renderSentence(reason) {
  return typeof reason === 'string' && Object.hasOwn(RENDER_REASONS, reason) ? RENDER_REASONS[reason].sentence : null;
}

/**
 * One page's render decision, in the room's words, or null when the crawl did
 * not record one. `loaded` is the crawler's own decision ('rendered' / 'raw'),
 * never inferred from the reason.
 */
export function renderNote(decision, reason) {
  if (decision !== 'rendered' && decision !== 'raw') return null;
  const words = Object.hasOwn(RENDER_REASONS, reason) ? RENDER_REASONS[reason] : null;
  if (!words) return null;
  return { loaded: decision === 'rendered', reason, short: words.short, sentence: words.sentence };
}

