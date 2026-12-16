/**
 * WHAT THE PRODUCT CONTAINS — one paragraph the narration reads.
 *
 * MEASURED ON PRODUCTION (docs/design/JARVIS-BASELINE.md §1, class 2). Asked
 * for rage-click replays, Ask said "open the Replays panel, set the event
 * filter to rage-clicks" — there is no such filter. Asked to track WhatsApp
 * clicks: "go to Events, create a new Click event" — there is no Events page.
 * Asked about Swaps: "use the element picker" — there is none. The model had
 * never been told what this product is, so it narrated a generic analytics
 * product, confidently, page by page.
 *
 * This is the index that fixes that: the pages as the sidebar names them
 * (the places and their tabs, `apps/web/src/dashboard/internals/places.js`, CVL-388 S7,
 * pinned by `ask-situation.test.ts` against that file's source), what opens from where,
 * and the things people ask for that are NOT here — so the honest sentence
 * "this product does not have that" is available to the model instead of an
 * invention. NO NUMERALS, so the citation gate has nothing to refuse in it.
 */
import { ROOMS as R, WORK } from '../../../packages/db/src/owner-words.ts';

export const PRODUCT_MANIFEST = [
  'WHAT THIS PRODUCT CONTAINS, so you never describe a page or a control that is not there.',
  'The sidebar has places, and the other pages are tabs at the top of a place:',
  `${R.home.menu} (tab ${R.live.menu}; ${WORK.ask} opens from it), ${R.insights.menu} (tabs ${R.tasks.menu}, ${R.alerts.menu});`,
  `${R.analytics.menu} (tabs ${R.paths.menu}, ${R.pageTypes.menu}), ${R.funnels.menu}, ${R.sessions.menu} (tab ${R.heatmaps.menu});`,
  `${R.health.menu} (tabs ${R.friction.menu}, ${R.errors.menu}); ${R.seo.menu} (three tabs: Site crawl, SEO content, Search Console);`,
  `${R.connectedApps.menu} (tab ${R.developer.menu}); and ${R.settings.menu} (tabs ${R.install.menu}, ${R.billing.menu}, ${R.digests.menu},`,
  `${R.connections.menu}, ${R.destinations.menu}). ${R.swaps.menu} is not in the sidebar; search finds it.`,
  'One recording opens from a to-do or a visit that names',
  'a page. There is NO events page and no way to define a custom event in the app: the tag records',
  'page views, clicks, form activity, errors and speed by itself, and a click on a phone or',
  `WhatsApp link is already counted as a contact click. ${R.swaps.menu} changes one element’s text by a CSS`,
  'selector you type; there is NO element picker. Recordings have NO rage-click or dead-click filter;',
  `${R.friction.menu} is how those are found. ${R.connections.menu} holds Google accounts only; Convertlyft`,
  'never changes the site’s code, and a code fix is steps a person applies. When the person',
  'asks for something not listed here, say plainly that the product does not have it and name the',
  'nearest thing it does — never describe a control you have not been told exists.',
].join(' ');
