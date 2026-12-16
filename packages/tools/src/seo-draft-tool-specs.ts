/**
 * [removed when published: a note that named a real site or a private business detail]
 * the product's own writer for a page, through MCP. cvl_seo_draft runs exactly the room's path — make-brief
 * (the SEO content brief: top results read, the stored plan, the model's write, the claim gate) and, once Ready,
 * apply-brief (the draft) — never a second writer. cvl_seo_draft_status follows it and answers the draft with what
 * the claim gate blanked or left out, and why. APPENDED, NEVER SHUFFLED (route-lock.json).
 */
import type { ToolSpec } from './spec';
import { anyObj, arr, bool, int, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

const keyword = { type: 'string', maxLength: 120, description: 'The search the page should rank for, as typed.' } as const;
const market = { type: 'integer', minimum: 1, description: 'Market as a location code (e.g. 2840 for the United States). Omit for the primary market.' } as const;

export const SEO_DRAFT_SPECS: readonly ToolSpec[] = [
  {
    name: 'cvl_seo_draft', title: 'Draft a page for a search',
    description:
      'Draft a page for one search with Convertlyft’s own writer: the same path as Generate brief then Send to Drafts in the SEO room. ' +
      'It reads the top results, makes the SEO content brief (one of the month’s, counted once it is Ready; a rebuild of one already counted this month is free) and writes the page from your site’s own words; a claim your site never makes becomes a [Fill in: …] gap for you. ' +
      'It does not wait: it answers at once with brief_id, status and poll_after_s; follow it with cvl_seo_draft_status. ' +
      'A brief made in the last 7 days is reused unless force is true; when it is Ready this saves the draft and answers it straight away (draft_not_saved says why when it could not be saved). ' +
      'page_url names the page on your own site it is for (omit for a new page). dry_run: true buys nothing and answers whether a brief would be reused, the SEO content briefs left this month, and what is missing for a good draft (site context, crawl text, site type).',
    inputSchema: {
      type: 'object',
      properties: {
        keyword,
        page_url: { type: 'string', maxLength: 2048, description: 'The page on this site the draft is for (full address on the site’s own domain). Omit for a new page.' },
        market,
        force: { type: 'boolean', description: 'Make the brief again even when one from the last 7 days exists.' },
        fresh: { type: 'boolean', description: 'With force: forget the stored evidence and read the top results again.' },
        dry_run: { type: 'boolean', description: 'Buy nothing: answer reuse, the briefs left, and what is missing for a good draft.' },
        confirm_cost: { type: 'integer', minimum: 0, description: 'Nothing is charged per call; on some plans a call estimated above this number is refused and buys nothing.' },
      },
      required: ['keyword'],
    },
    class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write', keepFields: ['brief_id', 'draft_id'],
  },
  {
    name: 'cvl_seo_draft_status', title: 'A page draft, and where it stands',
    description:
      'Where a cvl_seo_draft stands, and the draft once it is Ready: the title and meta description with their lengths, the H1, the outline, the body, the FAQ, the [Fill in: …] gaps you must fill, and the claim check: each line it blanked (with the writer’s sentence and why) or left out. ' +
      'Each refused sentence is refused_text: unverified, never to be reused as fact. Also why (what most top pages share), brief_evidence (pages read and blocked) and draft_id once the draft is saved (cvl_seo_draft saves it; when Ready with no draft_id, draft_not_saved says why, or to call cvl_seo_draft again to save it); owner_edited names the saved draft’s fields the owner changed in Drafts, which keep the owner’s words there (the title, meta, body … above are the brief’s). Name it by brief_id, or by keyword (and market). Reads only; buys nothing.',
    inputSchema: {
      type: 'object',
      properties: { brief_id: { type: 'string', maxLength: 64, description: 'The brief_id cvl_seo_draft answered.' }, keyword, market },
    },
    class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'], untrustedContent: true,
  },
];

/** CVL-446 O1: the SEO room's Drafts list (seo-room-reads.mjs readDrafts). Its own spec: appended at the END of the
 *  catalogue, never inside SEO_DRAFT_SPECS (route-lock order). */
export const SEO_DRAFTS_LIST_SPEC: ToolSpec = {
  name: 'cvl_seo_drafts', title: 'Your page drafts',
  description:
    'The page drafts this site has, as the SEO room’s Drafts list shows them: newest first, each with id, title, page, source (the brief’s search, or the fix it came from), status (draft, ready, published) and updatedAt; badge is how many are still draft. ' +
    'status filters the list; limit is fixed at the room’s page size and cursor pages it (next_cursor). id opens one draft in full: title, meta, H1, outline, body, FAQ, why, what the claim check blanked (gate), and where it was published. Reads only; changes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['draft', 'ready', 'published'] },
      id: { type: 'string', maxLength: 64, description: 'One draft’s id (a row’s id, or the draft_id cvl_seo_draft answered): that draft in full.' },
      cursor: { type: 'string', description: 'next_cursor from the previous page.' },
    },
  },
  class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'], untrustedContent: true,
};

/** CVL-446 B3: a draft is published. Its own spec, appended at the END of the catalogue (route-lock order). */
export const SEO_DRAFT_PUBLISH_SPEC: ToolSpec = {
  name: 'cvl_seo_draft_publish', title: 'Mark a page draft published',
  description:
    'Say a page draft is live: the SEO room’s Mark published. Name it by draft_id (from cvl_seo_drafts or cvl_seo_draft); url is where it went live, on this site’s own domain (omit to keep the address it has, or its page’s). ' +
    'The draft leaves the Drafts count. A draft for a page that already exists closes its SEO to-do and its brief now; a draft for a new page closes them once a crawl finds the page live with the draft’s title and H1 (a finished crawl also publishes such a draft by itself, published_via crawl). ' +
    'Idempotent: the same call again changes nothing (changed: false). A draft this site does not hold is refused with code not_found.',
  inputSchema: {
    type: 'object',
    properties: {
      draft_id: { type: 'string', maxLength: 64, description: 'The draft’s id.' },
      url: { type: 'string', maxLength: 2048, description: 'Where the page went live: a full address on this site’s own domain.' },
    },
    required: ['draft_id'],
  },
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write', keepFields: ['draft_id'],
};

const draftFields = {
  brief_id: t('string', 'null'), draft_id: t('string', 'null'), keyword: str,
  status: oneOf('queued', 'crawling', 'writing', 'ready', 'not_enough_evidence', 'failed', 'none'),
  stage: str, poll_after_s: t('integer', 'null'), est_ready_s: t('integer', 'null'), reason: t('string', 'null'),
  title: t('object', 'null'), meta: t('object', 'null'), h1: t('string', 'null'),
  outline: arr(obj({ level: int, text: str }, ['level', 'text'])), body: arr(obj({ heading: str, text: str }, ['heading', 'text'])),
  faq: arr(obj({ q: str, a: str }, ['q', 'a'])), schema: arr(str), fill_ins: obj({ count: int, list: arr(str) }, ['count', 'list']),
  gate: t('object', 'null'), why: arr(anyObj), evidence: str,
  brief_evidence: obj({ read: int, of: int, blocked: int, pending: int, low_confidence: bool }, ['read', 'of', 'blocked', 'low_confidence']),
  // 2026-10-21: why a Ready brief has no draft_id (apply-brief's refusal, or not sent yet); null otherwise.
  draft_not_saved: t('object', 'null'),
  // CVL-482 2.2: the saved draft's fields the owner changed in Drafts ('title' … 'faq'); a re-send keeps them.
  owner_edited: arr(str),
};

/** CVL-482 3.4: where a draft stands — kind (brief | fix), sourceRef (the brief's search, or the fix's issue), stage. */
const draftStage = {
  kind: oneOf('brief', 'fix'), sourceRef: str,
  stage: { ...t('string', 'null'), description: 'A brief draft on the Content briefs list: writing (still a draft) · ready_to_publish · live (published; Google is being measured) · worked · got_worse · no_clear_change. Null for a fix draft.' },
};

export const SEO_DRAFT_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_seo_draft: result({ ...draftFields, dry_run: bool, would_reuse: bool, briefs_left: t('integer', 'null'), site_type: t('string', 'null'), warnings: arr(str) }, ['status']),
  cvl_seo_draft_status: result(draftFields, ['status']),
  cvl_seo_draft_publish: result({
    evidence: str, draft_id: str, status: oneOf('published'), published_url: t('string', 'null'), published_at: t('string', 'null'),
    published_via: t('string', 'null'), changed: bool, closed: obj({ brief: bool, opportunities: int }, ['brief', 'opportunities']),
  }, ['draft_id', 'status', 'changed', 'closed']),
  cvl_seo_drafts: result({
    evidence: str, badge: int,
    // CVL-482 3.4 (changelog .1592): kind and sourceRef as each row always carried them, and the brief draft's stage.
    rows: arr(obj({ id: str, title: str, page: t('string', 'null'), source: str, status: oneOf('draft', 'ready', 'published'), updatedAt: str, ...draftStage }, ['id', 'title', 'source', 'status'])),
    next_cursor: t('string', 'null'),
    draft: { ...obj({ id: str, ...draftStage }), description: 'One draft in full (id given): its id, title, meta, H1, outline, body, FAQ, page and status; kind, sourceRef and stage as on a row, the stage of a published brief draft its Worked result once judged (worked, got_worse, no_clear_change).' },
  }, ['evidence']),
};
