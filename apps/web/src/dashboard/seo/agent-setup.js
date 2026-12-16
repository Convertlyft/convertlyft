/**
 * AGENT SETUP, IN THE SEO ROOM (wave 3, unit D) — which of the MCP server's
 * tools are the SEO room's, read off the manifest it publishes
 * (`/api/public/capabilities`, apps/mcp-server/lib/capabilities.ts).
 *
 * Tokens and the MCP address stay on the Developer page, site-wide: the room
 * links there and makes none. What it adds is the SEO slice of the published
 * list, so an owner can see what an agent may read here.
 *
 * THE NAMES BELOW ONLY CHOOSE; THE MANIFEST DECIDES. A tool listed here that
 * the server does not publish is not shown, and tests/seo-agent-setup.test.ts
 * fails when the MCP server registers an SEO tool this list does not name.
 */

/** The SEO room's tools: the SEO reads, the room's reads, its free writes,
 *  its two proposals (paid steps an agent can only ask for) and the crawl tools. */
export const SEO_TOOL_NAMES = Object.freeze([
  'cvl_seo_rank',
  'cvl_seo_keywords',
  'cvl_seo_competitors',
  'cvl_seo_backlinks',
  'cvl_seo_audit',
  'cvl_seo_ai',
  'cvl_seo_flow',
  'cvl_seo_keyword',
  'cvl_seo_opportunities',
  'cvl_seo_brief',
  'cvl_seo_agency_matrix',
  'cvl_seo_track_keywords',
  'cvl_seo_untrack_keywords',
  'cvl_seo_set_competitor_state',
  'cvl_seo_opportunity_track',
  'cvl_seo_set_keyword_money',
  'cvl_seo_map_keyword_page',
  'cvl_seo_add_keywords',
  'cvl_seo_add_market',
  'cvl_seo_run_flow',
  'cvl_seo_make_brief',
  'cvl_seo_sitemaps',
  'cvl_seo_submit_sitemap',
  'cvl_run_crawl',
  'cvl_site_pages',
  'cvl_page_content',
]);

/** The manifest's SEO tools, in its own order, each as it published it. */
export function seoTools(manifest) {
  const tools = Array.isArray(manifest?.tools) ? manifest.tools : [];
  return tools
    .filter((tool) => SEO_TOOL_NAMES.includes(tool?.name))
    .map((tool) => ({
      name: tool.name,
      title: typeof tool.title === 'string' && tool.title !== '' ? tool.title : tool.name,
      scopes: Array.isArray(tool.scopes) ? tool.scopes : [],
    }));
}
