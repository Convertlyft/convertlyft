// Run by `local-stack.ts --then`: fails when the demo stack does not answer with data.
// CVL_PERF_BASE and CVL_PERF_WS are set by the stack.
const base = process.env.CVL_PERF_BASE, ws = process.env.CVL_PERF_WS;
if (!base || !ws) throw new Error('demo-check: run it through scripts/perf/local-stack.ts --then');
const get = async (path, init) => {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(30000), ...init });
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r;
};
if (!(await (await get('/app/')).text()).includes('<div id="root"')) throw new Error('/app/ is not the dashboard');
const summary = await (await get(`/summary?ws=${ws}`)).json();
if (!summary.name || !summary.window) throw new Error('/summary has no site or dates');
const sites = await (await get('/workspaces')).json();
if (!Array.isArray(sites) || !(sites[0]?.sessions > 0)) throw new Error('/workspaces shows no visits');
const pages = await (await get(`/pages?ws=${ws}`)).json();
if (!(pages.totals?.views > 0)) throw new Error('/pages shows no views');
const mcp = await (await get('/api/mcp', {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'demo-check', version: '0' } } }),
})).json();
if (mcp.result?.serverInfo?.name !== 'convertlyft') throw new Error('the MCP endpoint did not introduce itself');
console.log(`demo ok: ${summary.name}, ${sites[0].sessions} visits, ${pages.totals.views} page views, MCP answering`);
