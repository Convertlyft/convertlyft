import * as React from 'react';
import PropTypes from 'prop-types';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { EXPECTABLE_ISSUES, GROUP_KEYS, groupName } from '../../../issue-page-types';

/** Findings one read asks for (ISSUE_TYPES_MAX in apps/web/seo-audit-issue-types.mjs), and reads at once. */
const BATCH = 10;
const PARALLEL = 3;
const EMPTY = { byIssue: null, inUse: null, available: true, pending: 0, failed: false, complete: false };

async function readBatch(ws, runId, ids) {
  const res = await fetch(`/seo/audit/issue-types?ws=${ws}&run=${runId}&issues=${encodeURIComponent(ids.join(','))}`);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error('not read');
  return body;
}

/**
 * PT21 — a crawl's findings by page type (GET /seo/audit/issue-types), read in batches.
 * The noindex findings are always read (their expectation changes the list itself); every other
 * finding only once the owner groups or filters by page type. `byIssue` is keyed by finding id;
 * `firstPending` until the first read answers; `complete` once every finding's types are in.
 */
export function useIssueTypes({ ws, runId, issues, wantAll, tick = 0, marked = [] }) {
  const ids = issues.filter((i) => i.issueId && (i.scope ?? 'page') === 'page' && (i.pageCount ?? 0) > 0).map((i) => i.issueId);
  const key = ids.join(',');
  const markedKey = marked.join(',');
  const [state, setState] = React.useState(EMPTY);
  // A layout effect: the list is held (firstPending) from the first paint, never shown then pulled.
  React.useLayoutEffect(() => {
    if (!ws || !runId) { setState(EMPTY); return undefined; }
    let cancelled = false;
    setState((s) => (s.runId === runId && s.byIssue ? s : { ...EMPTY, runId }));
    const all = key ? key.split(',') : [];
    // CVL-398: a finding with pages marked not a problem is read first too: its count changes.
    const first = all.filter((id) => EXPECTABLE_ISSUES.includes(id) || markedKey.split(',').includes(id));
    const rest = all.filter((id) => !first.includes(id));
    (async () => {
      try {
        // CVL-398: the route takes at most BATCH ids a read; marked findings can make the first read longer.
        const heads = first.length > BATCH
          ? await Promise.all(Array.from({ length: Math.ceil(first.length / BATCH) }, (_, i) => readBatch(ws, runId, first.slice(i * BATCH, i * BATCH + BATCH))))
          : [await readBatch(ws, runId, first)];
        const head = { ...heads[0], issues: heads.flatMap((h) => h.issues) };
        const byIssue = Object.fromEntries(head.issues.map((t) => [t.issueId, t]));
        const more = head.inUse && head.available && wantAll ? rest : [];
        if (cancelled) return;
        // Complete: every finding's types are in (nothing else to read, or all of it is being read now).
        const complete = !(head.inUse && head.available) || rest.length === 0 || wantAll;
        setState({ runId, byIssue, inUse: head.inUse, available: head.available, pending: more.length, failed: false, complete: complete && more.length === 0 });
        const batches = [];
        for (let i = 0; i < more.length; i += BATCH) batches.push(more.slice(i, i + BATCH));
        const worker = async () => {
          for (let b = batches.shift(); b; b = batches.shift()) {
            const got = await readBatch(ws, runId, b);
            if (cancelled) return;
            setState((s) => ({ ...s, byIssue: { ...s.byIssue, ...Object.fromEntries(got.issues.map((t) => [t.issueId, t])) }, pending: s.pending - b.length, complete: s.pending - b.length === 0 }));
          }
        };
        await Promise.all(Array.from({ length: PARALLEL }, worker));
      } catch {
        if (!cancelled) setState((s) => ({ ...s, pending: 0, failed: true }));
      }
    })();
    return () => { cancelled = true; };
  }, [ws, runId, key, wantAll, tick, markedKey]);
  return { ...state, firstPending: Boolean(ws && runId) && state.runId === runId && state.byIssue === null && !state.failed };
}

/** One finding's page types, read when its drawer opens before the list has them. */
export function useOneIssueTypes({ ws, runId, issueId }) {
  const [got, setGot] = React.useState(null);
  React.useEffect(() => {
    setGot(null);
    if (!ws || !runId || !issueId) return undefined;
    let cancelled = false;
    readBatch(ws, runId, [issueId]).then((b) => { if (!cancelled) setGot(b.issues[0] ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, [ws, runId, issueId]);
  return got;
}

/** The Issues tab's toolbar: Group by (Severity / Page type) and the page type filter. */
export function IssueTypeToolbar({ group, type, options, onGroup, onType, sorting, failed, waiting = false, types = true }) {
  const choices = options?.length ? options : GROUP_KEYS;
  return (
    <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, width: '100%' }}>
      <TextField select size="small" label="Group by" value={group} onChange={(e) => onGroup(e.target.value)} sx={{ minWidth: 170 }} disabled={waiting}>
        <MenuItem value="lane">Who fixes it</MenuItem>
        <MenuItem value="severity">Severity</MenuItem>
        {types ? <MenuItem value="type" disabled={waiting}>Page type</MenuItem> : null}
      </TextField>
      {types ? (
        <TextField select size="small" label="Page type" value={type} onChange={(e) => onType(e.target.value)} sx={{ minWidth: 180 }} disabled={waiting}
          slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
          <MenuItem value="">All page types</MenuItem>
          {choices.map((k) => <MenuItem key={k} value={k}>{groupName(k)}</MenuItem>)}
        </TextField>
      ) : null}
      {sorting ? (
        <Stack role="status" sx={{ flexGrow: 1, minWidth: 180 }} spacing={0.5}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Sorting issues by page type…</Typography>
          <LinearProgress aria-hidden />
        </Stack>
      ) : null}
      {failed ? <Typography role="status" variant="body2" sx={{ color: 'text.secondary' }}>Page types did not load. The list below is by severity.</Typography> : null}
    </Stack>
  );
}
IssueTypeToolbar.propTypes = {
  group: PropTypes.string.isRequired, type: PropTypes.string.isRequired, options: PropTypes.array,
  onGroup: PropTypes.func.isRequired, onType: PropTypes.func.isRequired, sorting: PropTypes.bool, failed: PropTypes.bool, waiting: PropTypes.bool, types: PropTypes.bool,
};
