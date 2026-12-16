// "Try these prompts" (touch-ups #23). Each prompt names the connector tool it
// leans on. CONNECTOR_TOOLS is that list. CVL-388 S0b: scripts/tests/route-lock.test.ts
// checks every name against the live door's lock (.archive/web/lib/route-lock.json),
// not the undeployed apps/mcp-server catalogue.
export const CONNECTOR_TOOLS = ['cvl_kpi', 'cvl_explain', 'cvl_behavior_report', 'cvl_seo_opportunities', 'cvl_seo_make_brief'];

export const PROMPTS = [
  { tool: 'cvl_kpi', text: (w) => `Using Convertlyft, give me ${w}'s headline numbers for the last 28 days.` },
  { tool: 'cvl_explain', text: (w) => `Using Convertlyft, explain the biggest change on ${w} this week.` },
  { tool: 'cvl_behavior_report', text: (w) => `Using Convertlyft, where are people getting stuck on ${w}?` },
  { tool: 'cvl_seo_opportunities', text: (w) => `Using Convertlyft, list ${w}'s top SEO opportunities.` },
  { tool: 'cvl_seo_make_brief', paid: true, text: (w) => `Using Convertlyft, write a brief for ${w}'s best SEO opportunity — this counts toward my plan and needs a token with seo:write.` },
];

/** The prompt, filled with the workspace name (the site address is not available on this page). */
export const promptText = (prompt, workspace) => prompt.text(workspace || 'my site');

export const GUIDE_URL = 'https://convertlyft.example/developers';
