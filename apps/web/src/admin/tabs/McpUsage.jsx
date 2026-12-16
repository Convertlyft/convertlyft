import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from '../lib/api';
import {
  CHANGE_KINDS, MCP_WINDOWS, SIGNALS, changeBody, changeLine, clientLabel, funnelRows, ms, ofCount, outcomeSplit, p95Note, share, tokens,
} from '../lib/mcp-usage';
import { LoadFailed, Section, SimpleTable, SourceNote, Tile, Tiles, useTabData } from '../ops-parts';

// CVL-859: the MCP usage view, under the Ask & MCP tab. Who connects, what they call, what to optimize, and the
// optimization log. Outsiders only unless the switch adds our own accounts and Ask's steps. Tokens here are always
// "estimated answer tokens": our count of what we sent back, never the customer's model usage, which we cannot see.

const sub = (text) => <Typography variant="subtitle2" sx={{ mt: 2 }}>{text}</Typography>;
const SOURCE = 'api_audit (raw, 90 days), surface mcp';

export default function McpUsage() {
  const [days, setDays] = React.useState(7);
  const [all, setAll] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  const { data, failed } = useTabData('/api/admin/mcp-usage', days, { traffic: all ? 'all' : null, r: reload || null });
  const d = data;
  return (
    <Box>
      <Section title="MCP usage">
        {failed ? <LoadFailed what="MCP usage" /> : null}
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
          <TextField select size="small" label="Window" value={days} onChange={(e) => setDays(Number(e.target.value))} sx={{ minWidth: 160 }}>
            {MCP_WINDOWS.map((n) => <MenuItem key={n} value={n}>Last {n} UTC days</MenuItem>)}
          </TextField>
          <FormControlLabel control={<Switch checked={all} onChange={(e) => setAll(e.target.checked)} />} label="Include our own accounts and Ask's steps" />
          {d ? (
            <Typography variant="caption" color="text.secondary">
              Calls in window by who sent them: {d.trafficSplit.map((t) => `${t.traffic} ${t.calls}`).join(' · ') || 'none'}
            </Typography>
          ) : null}
        </Box>
        <SourceNote window={d?.window} source={`${SOURCE}; ${all ? 'everyone' : 'outsiders only'}`} />
      </Section>

      <Section title="1. Adoption">
        <Tiles>
          <Tile label="New credentials" value={d?.adoption.funnel.newCredentials} note="first MCP call ever in this window" />
          <Tile label="First tool call" value={d?.adoption.funnel.firstToolCall} />
          <Tile label="Came back a later week" value={d?.adoption.funnel.cameBack} />
          <Tile label="Served with no token" value={d?.adoption.servedWithoutToken} note="initialize, tools/list, public tools; not added to the funnel" />
        </Tiles>
        {sub('Active people and credentials')}
        <SimpleTable rowKey={(r) => `${r.grain} ${r.period}`} rows={d?.adoption.active}
          columns={[{ key: 'grain', label: 'Per' }, { key: 'period', label: 'Starting (UTC)', mono: true }, { key: 'people', label: 'People', align: 'right' }, { key: 'credentials', label: 'Credentials', align: 'right' }]} />
        {sub('New connections per week')}
        <SimpleTable rowKey={(r) => r.week} rows={d?.adoption.newPerWeek} columns={[{ key: 'week', label: 'Week of (UTC)', mono: true }, { key: 'credentials', label: 'New credentials', align: 'right' }]} />
        {sub('Connection funnel')}
        <SimpleTable rowKey={(r) => r.step} rows={d ? funnelRows(d.adoption.funnel) : null}
          columns={[{ key: 'step', label: 'Step' }, { key: 'count', label: 'Count', align: 'right' }, { key: 'note', label: 'Counts what' }]} />
        {sub('The door, for calls with no real credential (per day counters)')}
        <SimpleTable rowKey={(r) => `${r.kind} ${r.reason} ${r.tool}`} rows={d?.adoption.door}
          columns={[{ key: 'kind', label: 'Kind' }, { key: 'reason', label: 'Reason', mono: true }, { key: 'tool', label: 'Public tool', mono: true }, { key: 'calls', label: 'Calls', align: 'right' }]} />
      </Section>

      <Section title="2. Who connects">
        <SimpleTable rowKey={(r) => `${r.name} ${r.version}`} rows={d?.clients}
          columns={[{ key: 'client', label: 'Last client seen on this credential (unverified)', render: clientLabel }, { key: 'calls', label: 'Calls', align: 'right' }, { key: 'credentials', label: 'Credentials', align: 'right' }]} />
        {sub('OAuth or a token made by hand')}
        <SimpleTable rowKey={(r) => r.kind} rows={d?.kinds} columns={[{ key: 'kind', label: 'Kind' }, { key: 'calls', label: 'Calls', align: 'right' }, { key: 'credentials', label: 'Credentials', align: 'right' }]} />
        {sub('Sites (top 20)')}
        <SimpleTable rowKey={(r) => r.site} rows={d?.sites} columns={[{ key: 'site', label: 'Site', mono: true }, { key: 'calls', label: 'Calls', align: 'right' }, { key: 'credentials', label: 'Credentials', align: 'right' }]} />
      </Section>

      <Section title="3. Usage per tool">
        <Typography variant="caption" color="text.secondary">{d ? `${p95Note(d.p95MinSample)}. "No outcome": calls from before outcomes were recorded, or not finished ${d.unfinishedAfterSeconds} s after they started. A call that finishes later, up to 15 minutes in, then moves from "no outcome" to its outcome.` : null}</Typography>
        <SimpleTable rowKey={(r) => r.tool} rows={d?.tools}
          columns={[
            { key: 'tool', label: 'Tool', mono: true }, { key: 'calls', label: 'Calls', align: 'right' }, { key: 'callers', label: 'Callers', align: 'right' },
            { key: 'split', label: 'Outcome', render: outcomeSplit }, { key: 'p50', label: 'p50', align: 'right', render: (r) => ms(r.p50Ms) },
            { key: 'p95', label: 'p95', align: 'right', render: (r) => ms(r.p95Ms) },
            { key: 'tokens', label: 'Estimated answer tokens: avg / p95 / total', align: 'right', render: (r) => `${tokens(r.tokens.avg)} / ${tokens(r.tokens.p95)} / ${tokens(r.tokens.total)}` },
          ]} />
      </Section>

      <Section title="4. Reliability">
        <Typography variant="caption" color="text.secondary">Timeouts (a window too big for the time there is) and "database busy" answers are counted apart from other failures.</Typography>
        {sub('By tool')}
        <SimpleTable rowKey={(r) => r.tool} rows={d?.tools}
          columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'perDay', label: 'Calls a day', align: 'right', render: (r) => r.perDay.toFixed(1) },
            { key: 'failed', label: 'Failed (ours)', align: 'right', render: (r) => ofCount(r.failed, r.calls) }, { key: 'busy', label: 'Busy', align: 'right' },
            { key: 'timeout', label: 'Timeout', align: 'right' }, { key: 'p95', label: 'p95', align: 'right', render: (r) => ms(r.p95Ms) }]} />
        {sub('By client')}
        <SimpleTable rowKey={(r) => `${r.name} ${r.version}`} rows={d?.clients}
          columns={[{ key: 'client', label: 'Client (unverified)', render: clientLabel }, { key: 'perDay', label: 'Calls a day', align: 'right', render: (r) => r.perDay.toFixed(1) },
            { key: 'failed', label: 'Failed (ours)', align: 'right', render: (r) => ofCount(r.failed, r.calls) }, { key: 'busy', label: 'Busy', align: 'right' },
            { key: 'timeout', label: 'Timeout', align: 'right' }, { key: 'p95', label: 'p95', align: 'right', render: (r) => ms(r.p95Ms) }]} />
      </Section>

      <Optimize d={d} />
      <ChangeLog d={d} onAdded={() => setReload((n) => n + 1)} />
    </Box>
  );
}

function Optimize({ d }) {
  const tools = d?.tools ?? [];
  const s = d?.signals;
  return (
    <Section title="5. Optimize">
      {sub('Same credential, tool and arguments again within 5 minutes: paging or limits need tuning, or the answer was unclear')}
      <SimpleTable rowKey={(r) => r.tool} rows={s?.repeats} columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'repeats', label: 'Repeats', align: 'right', render: (r) => ofCount(r.repeats, r.calls) }]} />
      {sub('Arguments that did not fit, by tool: the description or schema is unclear')}
      <SimpleTable rowKey={(r) => r.tool} rows={tools.filter((r) => r.invalidArguments > 0)} columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'inv', label: 'Invalid arguments', align: 'right', render: (r) => ofCount(r.invalidArguments, r.calls) }]} />
      {sub(`Answers refused for size, or within reach of the 25,000-token ceiling (≥ ${d?.nearLimitTokens ?? '—'}): better defaults, filters, summaries`)}
      <SimpleTable rowKey={(r) => r.tool} rows={tools.filter((r) => r.tooLarge + r.nearLimit > 0)} columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'tl', label: 'Refused for size', align: 'right', render: (r) => ofCount(r.tooLarge, r.calls) }, { key: 'nl', label: 'Near the ceiling', align: 'right', render: (r) => ofCount(r.nearLimit, r.calls) }]} />
      {sub('How often `fields` is used: whether callers know they can ask for less')}
      <SimpleTable rowKey={(r) => r.tool} rows={tools.filter((r) => r.fieldsKnown > 0)} columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'f', label: 'Used fields', align: 'right', render: (r) => ofCount(r.fieldsUsed, r.fieldsKnown) }]} />
      {sub('Tool A then tool B in one session (30 minutes): candidates to combine')}
      <SimpleTable rowKey={(r) => `${r.first} ${r.then}`} rows={s?.pairs} columns={[{ key: 'first', label: 'First', mono: true }, { key: 'then', label: 'Then', mono: true }, { key: 'times', label: 'Times', align: 'right' }]} />
      {sub('Tools with no call in 30 days: candidates to hide or remove (only tools called at some point in the kept history)')}
      <SimpleTable rowKey={(r) => r.tool} rows={s?.neverCalled30d} empty="Every tool called in the kept history was called in the last 30 days." columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'lastAt', label: 'Last call (UTC)', mono: true }]} />
      {sub('Discovery per session: the cost of finding tools, and whether the core set is right')}
      <Typography variant="body2">{s ? `${s.discovery.sessions} sessions · tools/list ${s.discovery.toolsList} · cvl_search_tools ${s.discovery.searchTools}` : '—'}</Typography>
      {sub('Errors up after a logged change (refused + failed share, newest change per tool, both sides at the minimum sample)')}
      <SimpleTable rowKey={(r) => r.changeId} rows={s?.regressions} empty="No tool's newest change was followed by a higher share." columns={[{ key: 'tool', label: 'Tool', mono: true }, { key: 'b', label: 'Before', align: 'right', render: (r) => `${share(r.before)} of ${r.calls.before}` }, { key: 'a', label: 'After', align: 'right', render: (r) => `${share(r.after)} of ${r.calls.after}` }]} />
    </Section>
  );
}

function ChangeLog({ d, onAdded }) {
  const [form, setForm] = React.useState({ tool: '', kind: 'description', why: '', signal: '', commitSha: '', changedAt: '' });
  const [problem, setProblem] = React.useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const add = async () => {
    const parsed = changeBody(form);
    if (parsed.error) return setProblem(parsed.error);
    try {
      await adminFetch('/api/admin/mcp-usage', { method: 'POST', body: parsed.body });
      setProblem(null);
      setForm((f) => ({ ...f, why: '', commitSha: '' }));
      onAdded();
    } catch {
      setProblem('Not saved. Your role may only read, or the server refused it.');
    }
    return undefined;
  };
  const side = (s) => `${s.calls} calls · ${s.callers} callers · invalid ${s.invalidArguments} · refused ${s.refused} · failed ${s.failed} · p50 ${ms(s.p50Ms)} · p95 ${ms(s.p95Ms)} · avg est. answer tokens ${tokens(s.avgTokens)} · repeats ${s.repeats}`;
  return (
    <Section title="6. Optimization log">
      <Typography variant="caption" color="text.secondary">
        {d ? `Before and after: ${d.window.days} days either side of each change. Below ${d.minSample} calls on either side a row says "not enough calls to judge". It says what moved after a change, never that the change caused it. A correction is a new row.` : null}
      </Typography>
      <Box sx={{ display: 'grid', gap: 1, gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, mt: 1 }}>
        <TextField size="small" label="Tool" value={form.tool} onChange={set('tool')} slotProps={{ htmlInput: { maxLength: 80 } }} />
        <TextField select size="small" label="What changed" value={form.kind} onChange={set('kind')}>{CHANGE_KINDS.map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}</TextField>
        <TextField select size="small" label="Signal that prompted it" value={form.signal} onChange={set('signal')}><MenuItem value="">none</MenuItem>{SIGNALS.map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}</TextField>
        <TextField size="small" label="Why" value={form.why} onChange={set('why')} slotProps={{ htmlInput: { maxLength: 500 } }} />
        <TextField size="small" label="Commit" value={form.commitSha} onChange={set('commitSha')} slotProps={{ htmlInput: { maxLength: 40 } }} />
        <TextField size="small" type="datetime-local" label="When it went live" value={form.changedAt} onChange={set('changedAt')} InputLabelProps={{ shrink: true }} />
      </Box>
      <Button variant="outlined" size="small" sx={{ mt: 1 }} onClick={add}>Add to the log</Button>
      {problem ? <Alert severity="warning" sx={{ mt: 1 }}>{problem}</Alert> : null}
      {(d?.changes ?? []).map((c) => (
        <Box key={c.id} sx={{ mt: 2, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Typography variant="body2"><b>{c.tool}</b> · {c.kind} · {new Date(c.changedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC{c.commitSha ? ` · ${c.commitSha}` : ''}{c.signal ? ` · signal: ${c.signal}` : ''}{c.afterComplete ? '' : ' · after side still incomplete'}</Typography>
          <Typography variant="body2" color="text.secondary">{c.why}</Typography>
          {['outsider', 'internal'].map((g) => (
            <Box key={g} sx={{ mt: 1 }}>
              <Typography variant="caption" sx={{ display: 'block' }}><b>{g === 'outsider' ? 'Outsiders' : 'Ours and Ask'}:</b> {changeLine(c[g])}</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>Before: {side(c[g].before)}</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>After: {side(c[g].after)}</Typography>
            </Box>
          ))}
        </Box>
      ))}
    </Section>
  );
}
