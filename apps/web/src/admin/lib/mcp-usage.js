// CVL-859: what the MCP usage view prints, as pure functions (tested in apps/web/tests/admin-mcp-usage-ui.test.ts).
// Nothing here invents a number: a figure the server did not send is "—", and every share carries its count.

export const MCP_WINDOWS = [7, 28, 90];
export const CHANGE_KINDS = ['description', 'schema', 'default_limit', 'paging', 'merged', 'hidden', 'removed'];
export const SIGNALS = ['repeats', 'invalid_arguments', 'near_limit', 'fields_use', 'pairs', 'never_called', 'discovery', 'regression'];

/** "12 of 40 (30%)", never a bare rate. */
export function ofCount(n, d) {
  if (d === null || d === undefined || d === 0) return `${n ?? 0} of 0`;
  return `${n} of ${d} (${Math.round((100 * n) / d)}%)`;
}

export const ms = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)} ms`);
export const p95Note = (minSample) => `p95 shows from ${minSample} calls; below that it is "—"`;
export const tokens = (v) => (v === null || v === undefined ? '—' : Math.round(v).toLocaleString('en-US'));
export const share = (v) => (v === null || v === undefined ? '—' : `${(100 * v).toFixed(1)}%`);

/** The tool's outcome split, with the counts the shares are of. */
export function outcomeSplit(r) {
  return `${r.ok} ok · ${r.refused} refused · ${r.failed} failed${r.noOutcome ? ` · ${r.noOutcome} no outcome` : ''}`;
}

/** The client column: what the caller named in initialize, unverified, or why there is none. */
export function clientLabel(r) {
  if (!r.name) return 'none named (a token used without initialize, or from before 0578)';
  return r.version ? `${r.name} ${r.version}` : r.name;
}

/** One line per traffic group of a logged change: the verdict, and what moved (shares, with both counts). */
export function changeLine(group) {
  const counts = `${group.before.calls} calls before, ${group.after.calls} after`;
  if (group.verdict === 'not enough calls to judge') return `Not enough calls to judge (${counts}).`;
  const moved = group.moved.map((m) => `${m.label} ${share(m.before)} → ${share(m.after)}`).join('; ');
  return `${group.verdict[0].toUpperCase()}${group.verdict.slice(1)} (${counts})${moved ? `: ${moved}` : ': nothing moved'}.`;
}

/** The funnel, in order. Served-with-no-token is shown beside it, never added in. */
export function funnelRows(f) {
  return [
    { step: 'Refused: no or unknown credential', count: f.refusedNoCredential, note: 'counted per day, never a row each; at least this many' },
    { step: 'OAuth apps registered', count: f.oauthRegistered, note: 'all registrations, ours included' },
    { step: 'Tokens issued (OAuth)', count: f.tokensIssued.oauth, note: 'ours included; Ask step tokens left out' },
    { step: 'Tokens issued (created by hand)', count: f.tokensIssued.manual, note: 'ours included; Ask step tokens left out' },
    { step: 'First tool call', count: f.firstToolCall, note: 'credentials whose first tool call ever is in this window' },
    { step: 'Came back in a later week', count: f.cameBack, note: 'of those, with tool calls in two or more weeks' },
  ];
}

/** The change form's body, or the first problem with it. Mirrors the server's checks so the page can say why early. */
export function changeBody(form) {
  const tool = String(form.tool ?? '').trim();
  if (!/^[a-z][a-z0-9_]{1,79}$/.test(tool)) return { error: 'Tool: the tool name as it is called, e.g. cvl_kpi.' };
  if (!CHANGE_KINDS.includes(form.kind)) return { error: 'Pick what changed.' };
  const why = String(form.why ?? '').trim();
  if (why.length < 1 || why.length > 500) return { error: 'Why: 1 to 500 characters.' };
  const at = new Date(form.changedAt);
  if (Number.isNaN(at.getTime())) return { error: 'When it went live: a date and time.' };
  const sha = String(form.commitSha ?? '').trim();
  if (sha && !/^[0-9a-f]{7,40}$/i.test(sha)) return { error: 'Commit: 7 to 40 hex characters.' };
  return { body: { tool, kind: form.kind, why, signal: form.signal || null, commitSha: sha || null, changedAt: at.toISOString() } };
}
