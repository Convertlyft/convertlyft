/**
 * CVL-583 v6 — every read the product has, called once for the site and the review's days (owner, 30 Oct: "every read
 * tool once per site … no silent gaps"). The MCP catalogue's reads run in-process exactly as the review job runs them
 * (runReadTool); the production door's own reads (visit search, behaviour report, figure definitions) run from its
 * registry. Reads that need an earlier answer (a funnel's id, a page the crawl holds, an error's fingerprint) follow
 * it. A read that is never called is in NOT_CALLED with the reason, and the review prints that reason.
 * Everything runs on a read-only driver (read-only.ts): a read that writes on the side is skipped, never sent.
 */
import type { PgDriver } from '../../../packages/db/src/driver';
import { runReadTool } from '../tools';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Days { from: string; to: string }
/** `code`: a refusal's own code (a ToolFailure's detail.code, KpiWindowTooLarge's code), e.g. window_too_large. */
export interface ReadRecord { label: string; tool: string; args: Any; ok: boolean; ms: number; error?: string; code?: string }
/** CVL-933: the reads page 1's three numbers come from (compose.ts coverNumbers; facts-ab, facts-cd, facts-e). */
export const PAGE1_READS = ['kpi_w', 'kpi_b', 'traffic_device_w', 'traffic_device_b', 'gsc_totals_w', 'gsc_totals_b', 'funnel_main_w'];
/** CVL-933: the one plain line a read the review's time ran out on carries ("What we read"); owner wording pending. */
export const NOT_IN_TIME = 'not read in time this week';
const codeOf = (e: unknown): string | undefined => {
  const c = (e as { detail?: { code?: unknown }; code?: unknown })?.detail?.code ?? (e as { code?: unknown })?.code;
  return typeof c === 'string' ? c : undefined;
};
export interface Gathered {
  windows: { W: Days; B: Days };
  answers: Record<string, Any>;
  calls: ReadRecord[];
  /** Reads that follow an earlier answer and had nothing to follow (no error group, no crawled page …), with why. */
  notNeeded: Array<{ tool: string; why: string }>;
}

/** Reads a review never calls, and the reason the "What we read" appendix prints. */
export const NOT_CALLED: Record<string, string> = {
  cvl_whoami: 'describes an AI app’s own key; a review holds none',
  cvl_public_seo_scan: 'starts a new public scan; a review never starts one (the site’s own crawl answers instead)',
  cvl_public_seo_scan_result: 'reads a public scan, and a review starts none',
  cvl_public_agent_readiness: 'starts a public scan; not measured here (run the free check at convertlyft.example/agent-readiness)',
  cvl_crawl_page: 'replaced by the page reads of the site’s own crawl (cvl_page_content with each page’s address)',
  cvl_check_claim: 'the review checks its own sentences with the same rules, in-process',
  cvl_docs_search: 'searches Convertlyft’s help pages, which say nothing about this site',
  cvl_live_feed: 'shows the last few minutes, not the review’s days',
  cvl_usage: 'the account’s plan allowance, not this site’s data',
  cvl_site_context: 'holds what the site’s owner wrote about it, not a measurement; a review reports what was measured',
  cvl_funnel_stopped: 'lists the visits behind one step cvl_funnel_report already counts; a review reports the figures, not visit lists',
  cvl_click_map: 'gives each clicked element by its key for a client that holds the live page; a review reads cvl_heatmap, which names the elements by their words',
  cvl_breakdown: 'splits visitors by fields a question picks; a review reads its own fixed splits (source, device, country, landing page, hour) with cvl_traffic_breakdown',
  cvl_breakdown_fields: 'lists the fields and values cvl_breakdown can use, and a review asks no breakdown',
  cvl_visitors_list: 'lists the single visitors behind a number; a review reports the figures, not visitor lists',
  cvl_visitor_trail: 'follows one visitor’s visits and events; a review reports the figures, not single visitors',
  cvl_outbound_links: 'counts clicks on links to other sites, which a review does not report',
};

/** The production door's own reads, which the catalogue does not carry. */
export const DOOR_READS = ['cvl_sessions_search', 'cvl_behavior_report', 'cvl_explain'] as const;
/**
 * CVL-737 slice 1: the names production answers from its own registry. A review reads them there, as the customer's AI
 * app and Ask's door do, so the PDF's numbers are production's (not the catalogue twin's, which goes with CVL-743).
 */
export const PRODUCTION_ANSWERS = ['cvl_kpi', 'cvl_install_verify', 'cvl_funnels_list', 'cvl_recall', 'cvl_proposals_list',
  'cvl_workspaces_list', 'cvl_issue_detail'] as const;
type Run = (tool: string, args: Any) => Promise<Any>;

/**
 * CVL-737 slice 1: production's cvl_kpi, the code its tool runs (buildReportScope, composeKpi), on the review's own
 * read-only connection. The tool's one write, its receipt, is the step a review leaves out: a review never writes.
 */
async function kpiOnReadOnly(db: PgDriver, workspaceId: string, args: Any): Promise<Any> {
  const [{ ConvertlyftDb }, { buildReportScope }, { composeKpi }] = await Promise.all([
    import('../../../packages/db/src/db'), import('../../../.archive/web/lib/report-scope'), import('../../../.archive/web/lib/composers/kpi'),
  ]);
  const read = new ConvertlyftDb(db);
  const params = new URLSearchParams();
  for (const key of ['window_handle', 'from', 'to', 'source', 'campaign']) if (typeof args[key] === 'string' && args[key] !== '') params.set(key, args[key]);
  const built = await buildReportScope(workspaceId, params, read);
  if (!built.ok) throw new Error(built.error);
  return { evidence: 'measured', ...(await composeKpi(read, built.scope)) };
}

/** The door's registry modules import each other in a ring; resource.ts first lets registry.ts finish loading. */
export async function doorRunner(db: PgDriver, workspaceId: string): Promise<Run> {
  await import('../../../.archive/web/lib/mcp/resource');
  const { TOOLS } = await import('../../../.archive/web/lib/mcp/registry');
  return async (tool, args) => {
    // Only the door's reads, by name and by class: nothing that writes or spends runs here (Orch review #1802).
    const t = TOOLS.find((x) => x.name === tool);
    if (!t) throw new Error(`${tool} is not on the door`);
    if (![...DOOR_READS, ...PRODUCTION_ANSWERS].includes(tool as never) || (t.class !== undefined && t.class !== 'read')) throw new Error(`${tool} is not a read`);
    if (tool === 'cvl_kpi') return kpiOnReadOnly(db, workspaceId, args);
    return (await t.run({ workspaceId, scopes: ['workspaces:read', 'reports:read', 'sessions:read', 'replays:read', 'issues:read', 'board:read'] as never,
      principal: { kind: 'ask', name: 'Site review' } as never, credential: 'review:job', scopedWorkspaceId: workspaceId }, args)) as Any;
  };
}

const rows = (o: Any | undefined, ...keys: string[]): Any[] => { for (const k of keys) if (Array.isArray(o?.[k])) return o![k]; return []; };
const SOURCES = ['paid', 'direct', 'organic_search', 'social', 'campaign', 'ai_tools', 'referral', 'email'];

/**
 * CVL-1047: a review asks some reads more than once with the same statement. cvl_paths answers each page it is asked
 * about by filtering the Paths page's one read (PAGE_FLOW_SQL), so a review ran that read 4 times, and on the biggest
 * site each one can take the 60 s statement cap. Here an identical statement (same SQL, same parameters) reaches the
 * database once per review; each caller gets its own copy of the rows. A failed one is not kept, so it can run again.
 * Reads only: the review's driver refuses writes (read-only.ts).
 */
export function onceEach(db: PgDriver): PgDriver {
  const seen = new Map<string, Promise<unknown[]>>();
  return new Proxy(db, { get(t, k) {
    const v = Reflect.get(t, k);
    if (k !== 'query') return typeof v === 'function' ? v.bind(t) : v;
    return (sql: string, params: unknown[] = []) => {
      const key = JSON.stringify([sql, params]);
      let rows = seen.get(key);
      if (!rows) { rows = t.query(sql as never, params as never) as Promise<unknown[]>; seen.set(key, rows); rows.catch(() => seen.delete(key)); }
      return rows.then((r) => structuredClone(r));
    };
  } });
}

/**
 * CVL-933: past its deadline (ms, on `clock`) a review starts no read but page 1's (PAGE1_READS): the rest are left
 * out, each named NOT_IN_TIME, and the review is written with what was read. Each read can take the 60 s statement
 * [removed when published: a note that named a real site or a private business detail]
 */
export async function gatherReads(o: { db: PgDriver; workspaceId: string; W: Days; B: Days; catalogue?: Run; door?: Run; deadline?: number; clock?: () => number }): Promise<Gathered> {
  const clock = o.clock ?? Date.now;
  const late = (label: string) => o.deadline !== undefined && clock() > o.deadline && !PAGE1_READS.includes(label);
  // CVL-933: a failed read is logged by its label, so a review that comes up short says which read did it.
  const failed = (label: string, ms: number, e: unknown) => { console.warn(`[site-reviews] read ${label} failed after ${ms} ms: ${String((e as Error)?.message ?? e).slice(0, 240)}`); };
  const once = onceEach(o.db);
  const cat: Run = o.catalogue ?? ((tool, args) => runReadTool(once, o.workspaceId, tool, args));
  const door = o.door ?? (await doorRunner(o.db, o.workspaceId));
  const answers: Record<string, Any> = {}; const calls: ReadRecord[] = []; const notNeeded: Gathered['notNeeded'] = [];
  const none = (tool: string, why: string) => { if (!notNeeded.some((x) => x.tool === tool)) notNeeded.push({ tool, why }); };
  const call = async (label: string, tool: string, args: Any = {}, via: Run = (PRODUCTION_ANSWERS as readonly string[]).includes(tool) ? door : cat): Promise<Any | undefined> => {
    if (late(label)) { none(tool, NOT_IN_TIME); return undefined; }
    const t = Date.now();
    try { const out = await via(tool, args); answers[label] = out; calls.push({ label, tool, args, ok: true, ms: Date.now() - t }); return out; }
    catch (e) { failed(label, Date.now() - t, e); calls.push({ label, tool, args, ok: false, ms: Date.now() - t, error: String((e as Error)?.message ?? e).slice(0, 240), code: codeOf(e) }); return undefined; }
  };
  const paged = async (label: string, tool: string, args: Any, max = 3): Promise<Any[]> => {
    const out: Any[] = []; let cursor: string | undefined;
    for (let i = 0; i < max; i++) {
      const a = await call(i ? `${label}_p${i + 1}` : label, tool, cursor ? { ...args, cursor } : args);
      if (!a) break; out.push(a); cursor = a.next_cursor ?? undefined; if (!cursor) break;
    }
    return out;
  };
  const { W, B } = o;
  const WB = [['w', W], ['b', B]] as const;

  // (a) the site, the tag, what counts, what is connected, what is known and open.
  for (const [label, tool] of [['workspaces', 'cvl_workspaces_list'], ['install', 'cvl_install_verify'], ['connections', 'cvl_connections_list'],
    ['event_meanings', 'cvl_event_meanings'], ['forms', 'cvl_forms'], ['page_type_rules', 'cvl_page_type_rules'],
    ['recall', 'cvl_recall'], ['proposals', 'cvl_proposals_list'], ['watch', 'cvl_watch']] as const) {
    await call(label, tool, {}); // production's recall answers its 50 newest rows (it takes no limit)
  }
  const funnels = await call('funnels', 'cvl_funnels_list');
  await paged('page_types', 'cvl_page_types', { with_views: true, limit: 200 }, 2);
  const todos = await call('todos_to_do', 'cvl_todos_list', { tab: 'to_do' });
  for (const tab of ['good_news', 'fixed', 'hidden'] as const) await call(`todos_${tab}`, 'cvl_todos_list', { tab });
  const open = rows(todos, 'todos').filter((t) => t.id).slice(0, 6);
  if (!open.length) none('cvl_todo_detail', 'no open to-do to open');
  for (const [i, t] of open.entries()) await call(`todo_detail_${i}`, 'cvl_todo_detail', { todo_id: String(t.id) });

  // (b) who came, from where; (c) what they did.
  for (const [k, w] of WB) {
    await call(`kpi_${k}`, 'cvl_kpi', w);
    await call(`sessions_${k}`, 'cvl_sessions_summary', w);
    for (const by of ['source', 'device', 'country', 'landing_page', 'hour'] as const) await call(`traffic_${by}_${k}`, 'cvl_traffic_breakdown', { ...w, by, limit: 50 });
    await call(`attribution_${k}`, 'cvl_attribution', { ...w, group: 'channel', models: ['first', 'last', 'last_non_direct', 'linear'] });
    await call(`page_conversions_${k}`, 'cvl_page_conversions', w);
    await call(`baselines_${k}`, 'cvl_page_baselines', { ...w, limit: 200 });
    await call(`checkout_health_${k}`, 'cvl_checkout_health', w);
    await call(`site_search_${k}`, 'cvl_site_search', { ...w, limit: 20 });
    await call(`checkout_values_${k}`, 'cvl_checkout_values', { ...w, bucket: 500 });
  }
  await call('conversion_paths_w', 'cvl_conversion_paths', { ...W, group: 'channel' });
  for (const s of rows(answers.traffic_source_w, 'rows').filter((r) => Number(r.visits) >= 100 && SOURCES.includes(String(r.key))).slice(0, 5)) {
    await call(`page_conversions_src_${s.key}_w`, 'cvl_page_conversions', { ...W, source: String(s.key) });
  }
  for (const [i, f] of rows(funnels, 'funnels').slice(0, 8).entries()) for (const [k, w] of WB) await call(`funnel_${i}_${k}`, 'cvl_funnel_report', { ...w, funnel_id: f.id });
  await call('funnel_main_w', 'cvl_funnel_report', W);
  for (const [k, w] of WB) for (const device of ['phones', 'computers'] as const) await call(`funnel_main_${device}_${k}`, 'cvl_funnel_report', { ...w, device });
  const landings = rows(answers.traffic_landing_page_w, 'rows').map((r) => String(r.key ?? '')).filter((p) => p.startsWith('/'));
  const top = [...new Set(['/', ...landings])].slice(0, 3);
  for (const [i, p] of top.entries()) await call(`paths_${i}_w`, 'cvl_paths', { ...W, path: p, limit: 20 });
  await call('paths_product_w', 'cvl_paths', { ...W, type: 'product', limit: 20 });

  // (d) where they struggled.
  for (const [k, w] of WB) {
    await paged(`rage_${k}`, 'cvl_rage_clicks', { ...w, limit: 20 }, 2);
    await paged(`dead_${k}`, 'cvl_dead_clicks', { ...w, limit: 20 }, 2);
    await call(`form_friction_${k}`, 'cvl_form_friction', w);
    await call(`speed_${k}`, 'cvl_page_speed', w);
    await paged(`issues_${k}`, 'cvl_issues_list', { ...w, limit: 30 }, 2);
    await paged(`attention_${k}`, 'cvl_page_attention', { ...w, limit: 20 }, 1);
  }
  const groups = rows(answers.issues_w, 'issues').filter((g) => g.fingerprint).slice(0, 3);
  if (!groups.length) for (const tool of ['cvl_issue_detail', 'cvl_error_brief']) none(tool, 'no error group in these days');
  for (const [i, g] of groups.entries()) {
    await call(`issue_detail_${i}`, 'cvl_issue_detail', { fingerprint: String(g.fingerprint), ...W }); // production counts it in the review's days
    await call(`error_brief_${i}`, 'cvl_error_brief', { fingerprint: String(g.fingerprint) });
    await call(`moment_error_${i}`, 'cvl_replay_moment', { fingerprint: String(g.fingerprint) });
  }
  for (const kind of ['rage', 'dead'] as const) {
    for (const [i, s] of rows(answers[`${kind}_w`], 'targets').slice(0, 2).entries()) {
      if (s.path && s.element) await call(`moment_${kind}_${i}`, 'cvl_replay_moment', { path: String(s.path), element: String(s.element), kind });
    }
  }
  if (!calls.some((c) => c.tool === 'cvl_replay_moment')) none('cvl_replay_moment', 'no error, rage click or dead click in these days to replay');
  await call('replays', 'cvl_replays_list', { limit: 20 });
  for (const [i, p] of top.slice(0, 2).entries()) for (const device of ['mobile', 'desktop'] as const) await call(`heatmap_${i}_${device}_w`, 'cvl_heatmap', { ...W, path: p, device, picture: false });
  await call('behavior_report_w', 'cvl_behavior_report', { ...W, limit: 20 }, door);
  await call('explain_w', 'cvl_explain', { from: `${W.from}T00:00:00Z`, to: `${W.to}T23:59:59Z`, verbose: true }, door);
  for (const [label, args] of [['sessions_search_paid_w', { channel: 'paid' }], ['sessions_search_crashed_w', { crashed: true }]] as const) {
    await call(label, 'cvl_sessions_search', { ...args, from: `${W.from}T00:00:00Z`, to: `${W.to}T23:59:59Z`, limit: 50 }, door);
  }

  // (e) will people find you: the site's own newest crawl (pages read by their stored address: CVL-610), search, rivals.
  const pages = await paged('site_pages', 'cvl_site_pages', { limit: 100 }, 5);
  const crawled = new Map(pages.flatMap((pg) => rows(pg, 'pages')).filter((r) => r.status === 200).map((r) => [String(r.path), String(r.url)]));
  const typed = rows(answers.page_types, 'pages');
  const byType = ['home', 'category_listing', 'product', 'pricing', 'signup', 'contact', 'service', 'blog_post']
    .map((t) => typed.filter((r) => r.type === t && crawled.has(String(r.path))).sort((a, b) => Number(b.views ?? 0) - Number(a.views ?? 0))[0]?.path)
    .filter(Boolean).map(String);
  const contentPaths = [...new Set([...landings.filter((p) => crawled.has(p)).slice(0, 2), ...byType])].slice(0, 6);
  if (!contentPaths.length) none('cvl_page_content', 'no page in the site’s newest crawl');
  for (const [i, p] of contentPaths.entries()) await call(`page_content_${i}`, 'cvl_page_content', { path: crawled.get(p)!, fixes: true });
  await call('crawl_status', 'cvl_crawl_status', { limit: 20 });
  for (const [label, tool] of [['seo_flow', 'cvl_seo_flow'], ['seo_overview', 'cvl_seo_overview'], ['seo_backlinks', 'cvl_seo_backlinks'], ['seo_ai', 'cvl_seo_ai'],
    ['seo_agency_matrix', 'cvl_seo_agency_matrix'], ['seo_sitemaps', 'cvl_seo_sitemaps'], ['seo_drafts', 'cvl_seo_drafts'], ['seo_server_logs', 'cvl_seo_server_logs']] as const) await call(label, tool);
  await paged('gsc_query', 'cvl_seo_search_console', { by: 'query', limit: 50 }, 2);
  await paged('gsc_page', 'cvl_seo_search_console', { by: 'page', limit: 50 }, 2);
  await paged('seo_rank', 'cvl_seo_rank', { limit: 100 }, 2);
  await paged('seo_keywords', 'cvl_seo_keywords', { limit: 100 }, 2);
  await paged('seo_competitors', 'cvl_seo_competitors', { limit: 50 }, 2);
  await paged('seo_audit', 'cvl_seo_audit', { limit: 50 }, 3);
  for (const action of ['improve', 'create', 'track'] as const) await call(`seo_opps_${action}`, 'cvl_seo_opportunities', { action, limit: 50 });
  const keyword = String(rows(answers.gsc_query, 'rows')[0]?.query ?? '');
  for (const [label, tool] of [['seo_keyword_top', 'cvl_seo_keyword'], ['seo_brief_top', 'cvl_seo_brief'], ['seo_draft_status_top', 'cvl_seo_draft_status']] as const) {
    if (keyword) await call(label, tool, { keyword }); else none(tool, 'no search shown on Google yet (Search Console has no query)');
  }
  // Search Console by day, from its stored capture: the rows cvl_seo_search_console sums, for the review's own days
  // (the tool reads a fixed 28 days). Read on the same read-only driver; the appendix names it as stored rows.
  const stored = async (label: string, sql: string, params: unknown[]) => {
    if (late(label)) { none('search console days (stored)', NOT_IN_TIME); return; }
    const t = Date.now();
    try { answers[label] = { rows: await o.db.query(sql, params) }; calls.push({ label, tool: 'search console days (stored)', args: { params }, ok: true, ms: Date.now() - t }); }
    catch (e) { failed(label, Date.now() - t, e); calls.push({ label, tool: 'search console days (stored)', args: { params }, ok: false, ms: Date.now() - t, error: String((e as Error)?.message ?? e).slice(0, 240), code: codeOf(e) }); }
  };
  const pos = 'round((sum(position * impressions) / nullif(sum(impressions), 0))::numeric, 2)::float';
  await stored('gsc_days', `select day::text, sum(clicks)::int clicks, sum(impressions)::int impressions, ${pos} position
    from gsc_page_day where workspace_id = $1 and search_type = 'web' and day between $2::date - 89 and $2::date group by 1 order by 1`, [o.workspaceId, W.to]);
  for (const [k, w] of WB) {
    await stored(`gsc_totals_${k}`, `select sum(clicks)::int clicks, sum(impressions)::int impressions, ${pos} position, count(distinct day)::int days
      from gsc_page_day where workspace_id = $1 and search_type = 'web' and day between $2::date and $3::date`, [o.workspaceId, w.from, w.to]);
    await stored(`gsc_queries_${k}`, `select query, sum(clicks)::int clicks, sum(impressions)::int impressions, ${pos} position
      from seo_gsc_query_day where workspace_id = $1 and day between $2::date and $3::date group by 1 order by 2 desc, 3 desc limit 50`, [o.workspaceId, w.from, w.to]);
    await stored(`gsc_pages_${k}`, `select split_part(page, '?', 1) page, sum(clicks)::int clicks, sum(impressions)::int impressions, ${pos} position
      from gsc_page_day where workspace_id = $1 and search_type = 'web' and day between $2::date and $3::date group by 1 order by 2 desc, 3 desc limit 50`, [o.workspaceId, w.from, w.to]);
  }
  return { windows: { W, B }, answers, calls, notNeeded };
}
