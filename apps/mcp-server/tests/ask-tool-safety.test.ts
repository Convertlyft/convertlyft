/**
 * CVL-648 (Ask S4): every tool the MCP door publishes declares Ask's safety fields (packages/db/src/ask-tool-safety.ts),
 * and they agree with the tool's own spec. A tool added to the catalogue without an entry fails here, and Ask refuses
 * to call it (safetyOf answers null, ask-tool-gate.ts refuses).
 */
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../lib/catalogue';
import { ASK_TOOL_SAFETY, safetyOf, UNTRUSTED_KINDS } from '../../../packages/db/src/ask-tool-safety';

/** Owner G11 (10-31): the changes Ask may make at once, with Undo. Written out here, apart from the table. */
const G11_INSTANT = [
  'cvl_remove_page_type_rule',
  'cvl_set_event_meaning',
  'cvl_set_form_purpose',
  'cvl_set_page_type',
  'cvl_seo_issue_not_a_problem',
  'cvl_seo_track_keywords',
  'cvl_seo_untrack_keywords',
  'cvl_todo_add',
  'cvl_todo_mark',
];

describe('Ask tool safety fields', () => {
  it('every catalogue tool has an entry, and no entry names a tool the catalogue lacks', () => {
    const names = TOOLS.map((t) => t.name).sort();
    expect(names.filter((n) => safetyOf(n) === null)).toEqual([]);
    // CVL-770 S24 (S2b): the one entry outside the catalogue is the live door's press-only tool (press-tools.ts).
    expect(Object.keys(ASK_TOOL_SAFETY).filter((n) => !names.includes(n))).toEqual(['cvl_create_funnel']);
  });

  it('an unknown name has no safety fields (fail closed), including prototype names', () => {
    for (const name of ['cvl_made_up', 'constructor', 'toString', '__proto__', '']) expect(safetyOf(name)).toBeNull();
  });

  it('a read effect only on a read tool; a write or spend is never read', () => {
    for (const t of TOOLS) {
      const s = safetyOf(t.name)!;
      expect([t.name, s.effect === 'read']).toEqual([t.name, t.class === 'read']);
    }
  });

  it('runs at once exactly the G11 list; every other change waits for a press', () => {
    const instant = TOOLS.filter((t) => safetyOf(t.name)!.effect === 'instant').map((t) => t.name).sort();
    expect(instant).toEqual([...G11_INSTANT].sort());
  });

  it('every tool whose spec says it carries customer text marks at least one field', () => {
    const unmarked = TOOLS.filter((t) => t.untrustedContent && Object.keys(safetyOf(t.name)!.untrusted).length === 0);
    expect(unmarked.map((t) => t.name)).toEqual([]);
  });

  it('every mark is one of the kinds, and every fetch or search argument is a real argument of its tool', () => {
    for (const t of TOOLS) {
      const s = safetyOf(t.name)!;
      for (const kind of Object.values(s.untrusted)) expect([t.name, UNTRUSTED_KINDS.includes(kind)]).toEqual([t.name, true]);
      for (const arg of [...(s.fetchArgs ?? []), ...(s.searchArgs ?? [])]) {
        expect([t.name, arg, arg in t.inputSchema.properties]).toEqual([t.name, arg, true]);
      }
    }
  });

  it('the tools that start a fetch of a URL declare it', () => {
    const fetchers = TOOLS.filter((t) => safetyOf(t.name)!.fetchArgs?.length).map((t) => t.name).sort();
    expect(fetchers).toEqual(['cvl_crawl_start', 'cvl_public_agent_readiness', 'cvl_public_seo_scan']);
  });

  // Review S3/S4 MEDIUM 3: every argument that carries an address is a declared fetch argument (logged, figure-checked,
  // held to the site or a seen URL), `webhook` (refused on every Ask call by ask-tool-gate.ts), or a page of this site
  // the tool names in stored data, never fetched from a host Ask picks. A new address argument fails here until placed.
  it('every argument that carries an address is a fetch argument, a refused webhook, or a page label of this site', () => {
    const PAGE_LABELS = [
      'cvl_crawl_page.url', 'cvl_seo_add_keywords.pageUrl', 'cvl_seo_add_keywords.page_url', 'cvl_seo_brief_published.url',
      'cvl_seo_draft.page_url', 'cvl_seo_draft_publish.url', 'cvl_seo_make_brief.page_url', 'cvl_seo_map_keyword_page.pageUrl',
      'cvl_seo_map_keyword_page.page_url', 'cvl_seo_submit_sitemap.feedpath',
      'cvl_seo_issue_not_a_problem.page',
      // Must sit under the site's Search Console property (gsc-sitemap-service.ts feedpathUnderProperty); Google reads it.
      'cvl_seo_sitemaps.path',
    ];
    const placed: string[] = [];
    for (const t of TOOLS) {
      const fetchArgs = safetyOf(t.name)!.fetchArgs ?? [];
      for (const [arg, spec] of Object.entries(t.inputSchema.properties as Record<string, { format?: string; description?: string }>)) {
        const address = /url|uri|href|link|webhook|feed|callback|endpoint/i.test(arg) || spec.format === 'uri'
          || /https?:\/\/|full address/i.test(spec.description ?? '');
        if (address && !fetchArgs.includes(arg) && arg !== 'webhook') placed.push(`${t.name}.${arg}`);
      }
    }
    expect(placed.sort()).toEqual([...PAGE_LABELS].sort());
    expect(TOOLS.filter((t) => 'webhook' in t.inputSchema.properties).map((t) => t.name)).toEqual(['cvl_crawl_start']);
  });
});
