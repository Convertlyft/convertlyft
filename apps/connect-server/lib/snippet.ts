// The two funnel templates the workspace row can carry. Ported from
// packages/db/src/stage-rules.ts so this service has no monorepo imports.
export type FunnelTemplate = 'ecommerce' | 'lead_gen';

/**
 * CVL-66 / S2 — the install snippet and the copy-ready hand-off blocks the
 * onboarding wizard shows. One source of truth: the status/template routes
 * return these strings and the wizard renders them, so what a seam test
 * asserts is literally what a customer copies.
 *
 * The attribute names are the FROZEN tracker's contract (tracker.ts: script
 * src /tracker.js, data-workspace-key, data-autocapture-ecommerce) — the
 * design draft's "t.js"/"data-key" is illustrative sample markup.
 */

export const TRACKER_SRC = 'https://convertlyft.example/tracker.js';

/**
 * G2 (SPEED-SCALE-BUILD): the address that serves a workspace's tag with its
 * config (its Swaps) baked in, in ONE request. `staging/vercel.json` rewrites
 * `/k/<key>/tracker.js` to the serve route; no static file lives at that path,
 * so the rewrite is not beaten by the filesystem the way `/tracker.js` is. The
 * old `/tracker.js?k=` line still works — as a 307, two blocking requests.
 */
export function keyedTrackerSrc(publicKey: string, origin = 'https://convertlyft.example'): string {
  return `${origin}/k/${publicKey}/tracker.js`;
}
export const INGEST_ENDPOINT = 'https://convertlyft.example/api/ingest';

/**
 * The Ecommerce template opts the snippet into the tracker's shipped
 * ecommerce autocapture (PRD A9a) so add_to_cart and checkout fire with zero
 * builder involvement. Lead-gen has no autocapture attribute.
 *
 * CVL-105: `purchase` is NOT in that list on a hosted checkout. This tag only
 * runs where the site's own pages run, and Shopify's checkout and
 * order-status pages are not among them (docs/adr-two-plane-tracking.md:8,11)
 * — so the tag is never loaded on the page that knows the order. No attribute
 * and no autocapture tier changes that; it is a platform boundary.
 */
export function installSnippet(publicKey: string, template: FunnelTemplate | null): string {
  const autocapture = template === 'ecommerce' ? ' data-autocapture-ecommerce="true"' : '';
  return `<script src="${TRACKER_SRC}" data-workspace-key="${publicKey}"${autocapture} defer></script>`;
}

/**
 * The same tag for Google Tag Manager (owner, 2026-11-13). A Custom HTML tag drops `data-*` attributes from a pasted
 * `<script>` (docs.umami.is/docs/google-tag-manager says so in those words), and the tracker returns at once without
 * its key: a paste that looks installed and sends nothing. So this one builds the element in code and sets each
 * attribute by hand. Not tried in a real container yet; its shape is pinned in tests/snippet-key.test.ts.
 */
export function gtmSnippet(publicKey: string, template: FunnelTemplate | null): string {
  const autocapture = template === 'ecommerce' ? `s.setAttribute('data-autocapture-ecommerce','true');` : '';
  return `<script>(function(){var s=document.createElement('script');s.src='${TRACKER_SRC}';s.setAttribute('data-workspace-key','${publicKey}');${autocapture}document.head.appendChild(s);})();</script>`;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * the link. Plugin 1.1.0 fills its field from `convertlyft_key` and saves nothing until the admin presses Save; an
 * older plugin ignores it, which is why the wizard keeps "copy the key" folded beside the button.
 * ponytail: WordPress in a subfolder gets a 404 here; read the folder from a wp-includes address in install-detect
 * when that matters.
 */
export function wordpressConnectUrl(siteUrl: string | null, publicKey: string): string | null {
  if (!/^https?:\/\//i.test(siteUrl ?? '') || !URL.canParse(siteUrl!)) return null;
  return new URL(`/wp-admin/options-general.php?page=convertlyft&convertlyft_key=${publicKey}`, siteUrl!).href;
}

/**
 * Snippet-install hand-off (PRD panel v2 M8): what a non-coder pastes into
 * their AI site builder's chat, or sends to whoever built the site.
 */
export function builderInstallInstructions(
  publicKey: string,
  template: FunnelTemplate | null,
): string {
  return (
    `Please add this script tag to every page of my site, inside the <head> element, so it loads site-wide: ` +
    `${installSnippet(publicKey, template)} — it is a read-only analytics tag and must not change any page ` +
    `content, styles, or checkout behavior.`
  );
}

/**
 * Ecommerce revenue completion (PRD A6): autocapture counts the Purchase
 * stage, but a currency-less amount never promotes revenue — this is how the
 * order total gets in, with its currency.
 *
 * The two paths are MUTUALLY EXCLUSIVE by construction. The Ecommerce snippet
 * turns autocapture on, and the frozen tracker already sends `purchase` on an
 * order-confirmation pageview when the page carries a
 * `data-cvl-event="purchase"` container or schema.org Order markup — so a
 * track() call on that same page would promote the same order's revenue twice
 * (properties.revenue is summed per event). The call is therefore scoped to
 * the only case autocapture cannot see: a confirmation page that marks up no
 * order at all.
 */
export const BUILDER_REVENUE_INSTRUCTIONS =
  `This applies only if my own site renders the order-confirmation page. ` +
  `If checkout is hosted somewhere my site's code does not run — Shopify's checkout is the common case — ` +
  `then none of the steps below can work there, and the order total has to reach Convertlyft another way. ` +
  `On my order-confirmation page the order total must reach Convertlyft exactly once. ` +
  `If that page already marks the order up — an element with data-cvl-event="purchase", or schema.org Order markup — ` +
  `put the total and its ISO currency code on that element, as data-cvl-value="49.90" data-cvl-currency="USD", ` +
  `and add no tracking call: the tag reads them from there. ` +
  `Only if the page has neither, add exactly one call when the order completes: ` +
  `convertlyft.track('purchase', { amount: 49.90, currency: 'USD' }) with the real order total and its ISO currency code. ` +
  `Never both — two purchase events for one order would double the revenue figures.`;

/**
 * Lead-gen closing event (PRD panel v2 H11): the Purchase stage is a
 * SERVER-side event posted with the workspace's secret key. The key itself is
 * never printed into a copy-ready block — it stays a placeholder the owner
 * substitutes, because these blocks get pasted into builder chats.
 *
 * WHERE THE OWNER GETS THE KEY (CVL-25 / H3): from the 201 body when the
 * workspace was created, or from Settings' "Issue a new secret key", which
 * shows the new one once. Settings cannot show the EXISTING key — the row
 * holds only its sha256 — and this comment used to say it could.
 *
 * event_id is a real UUID: ingest validates it as one (lib/validate-ingest),
 * so a prose placeholder would make the pasted example 400 on first try.
 */
export const SERVER_PURCHASE_INSTRUCTIONS = `# event_id is a UUID you generate once per deal — resending the same one is ignored, so retries are safe.
curl -X POST ${INGEST_ENDPOINT} \\
  -H "content-type: application/json" \\
  -d '{
    "event_key": "purchase",
    "workspace_key": "YOUR_SECRET_KEY",
    "email": "customer@example.com",
    "occurred_at": "2026-08-10T09:30:00Z",
    "properties": { "amount": 900, "currency": "AED" },
    "event_id": "19b6a3f3-f174-43a9-ab6a-e67fd87220f2"
  }'`;
