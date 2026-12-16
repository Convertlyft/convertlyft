import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { AnalyticsCard, PX, TABLE_SX } from './AnalyticsCard';
import { useLiveJson } from '../internals/useLiveJson';
import { MODELS, attributionUrl, byModelOf, pathsUrl } from '../internals/attributionReads';
import { replayHref } from '../internals/frictionPage';
import { ATTRIBUTION, EVIDENCE } from '../../../../../packages/db/src/owner-words';
import { EVENT_NAMES, purchaseWord } from '../internals/eventNames';
import { wholeRateText } from '../../../../../packages/db/src/rate-text';

/**
 * CVL-340 Story 11 (docs/EPIC-attribution-module.md): which visits led to each result, in Traffic.
 * Reads /api/reports/attribution (one read per model, for the comparison table) and
 * /api/reports/conversion-paths with the page's own dates. Every number comes from those answers;
 * this file computes nothing but sums and shares of what they returned.
 */
const LOOKBACKS = [7, 14, 30, 60, 90];
const GOALS = ['purchase', 'form_submit', 'contact_click', 'signup_joined'];
const PLATFORM_NAMES = {
  google: 'Google', meta: 'Meta', facebook: 'Facebook', instagram: 'Instagram', microsoft: 'Microsoft', bing: 'Bing',
  tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', youtube: 'YouTube', reddit: 'Reddit', pinterest: 'Pinterest',
  snapchat: 'Snapchat', whatsapp: 'WhatsApp', chatgpt: 'ChatGPT', perplexity: 'Perplexity', claude: 'Claude',
  gemini: 'Gemini', copilot: 'Copilot', gmail: 'Gmail', outlook: 'Outlook', klaviyo: 'Klaviyo', amazon: 'Amazon',
  duckduckgo: 'DuckDuckGo', yahoo: 'Yahoo', 'google shopping': 'Google Shopping',
};
const label = (channel, platform) => {
  const c = ATTRIBUTION.channels[channel] ?? channel;
  return platform ? `${c} · ${PLATFORM_NAMES[platform] ?? platform}` : c;
};
const fmt = (n, d = 0) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const money = (rev) => {
  const parts = Object.entries(rev ?? {}).filter(([, v]) => v > 0);
  if (!parts.length) return '—';
  return parts.map(([cur, v]) => { try { return v.toLocaleString('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }); } catch { return `${fmt(v)} ${cur}`; } }).join(' + ');
};
// Fixed bucket order: an object lists integer-like keys ('1') before the others, so never read Object.entries.
const LENGTH_ORDER = ['1', '2', '3-4', '5+'];
const TIME_ORDER = ['same_day', '1', '2-7', '8-30', '31+'];
// [removed when published: a note that named a real site or a private business detail]
const pct = (x) => (x == null ? '—' : wholeRateText(x));
/** CVL-1016: the results given to no channel, said in two parts: no visit seen, and a visit set aside as a likely bot. */
export const noVisitNote = (main, W) => {
  const aside = main.set_aside_likely_bot ?? 0;
  const unseen = main.no_tracked_visit - aside;
  const parts = [unseen > 0 ? `${W.noVisitSeen}: ${fmt(unseen)}` : null, aside > 0 ? `${W.setAsideBot}: ${fmt(aside)}` : null];
  return parts.filter(Boolean).join(' · ') || null;
};

function Tile({ title, value, note }) {
  return (
    <Box sx={{ flex: '1 1 150px', minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1.5, p: 1.5 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{title}</Typography>
      <Typography sx={{ fontSize: '1.375rem', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>
      {note ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{note}</Typography> : null}
    </Box>
  );
}
Tile.propTypes = { title: PropTypes.string.isRequired, value: PropTypes.node.isRequired, note: PropTypes.node };

/** One measured count as a bar row: the number is the text, the bar only its size (no colour identity). */
function BarRows({ title, rows }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <Box sx={{ flex: '1 1 260px', minWidth: 0 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>{title}</Typography>
      <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', '& td': { py: 0.5, typography: 'body2' } }}>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k}>
              <Box component="td" sx={{ width: '28%', color: 'text.secondary', pr: 1, whiteSpace: 'nowrap' }}>{r.k}</Box>
              <Box component="td" sx={{ width: '58%' }}>
                <Box
                  title={`${r.k}: ${fmt(r.n)}`}
                  sx={{ height: 10, borderRadius: '0 4px 4px 0', width: `${(r.n / max) * 100}%`, minWidth: r.n ? 2 : 0, bgcolor: 'primary.main', opacity: 0.85 }}
                />
              </Box>
              <Box component="td" sx={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(r.n)}</Box>
            </tr>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}
BarRows.propTypes = { title: PropTypes.string.isRequired, rows: PropTypes.arrayOf(PropTypes.shape({ k: PropTypes.string, n: PropTypes.number })).isRequired };

function PathChips({ steps }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
      {steps.map((s, i) => (
        <React.Fragment key={`${s.channel}-${s.platform}-${i}`}>
          {i ? <Box component="span" aria-hidden sx={{ color: 'text.secondary' }}>›</Box> : null}
          <Chip
            size="small"
            variant={s.channel.startsWith('paid_') ? 'filled' : 'outlined'}
            color={s.channel.startsWith('paid_') ? 'primary' : 'default'}
            label={`${label(s.channel, s.platform)}${s.count > 1 ? ` ×${s.count}` : ''}`}
            sx={{ maxWidth: '100%' }}
          />
        </React.Fragment>
      ))}
    </Box>
  );
}
PathChips.propTypes = { steps: PropTypes.array.isRequired };

export default function AttributionCard({ ws, from, to, range }) {
  const W = purchaseWord().attribution;
  const [model, setModel] = React.useState('last_non_direct');
  const [lookback, setLookback] = React.useState(30);
  const [goal, setGoal] = React.useState('purchase');
  const [firstOnly, setFirstOnly] = React.useState(false);
  const [group, setGroup] = React.useState('platform');
  const [collapse, setCollapse] = React.useState(true);
  const [open, setOpen] = React.useState(null);
  // CVL-388 S15a: the table shows the chosen model; "See all models" adds the other five (one read answers all six).
  const [allModels, setAllModels] = React.useState(false);
  const shown = allModels ? MODELS : [model];

  const read = { ws, from, to, lookback, goal, firstOnly, group };
  // One read for every model (QA-012: was one request per model, each repeating the same journeys read):
  // the table compares them, the tiles read the chosen one. The totals are the same for every model.
  const all = useLiveJson(attributionUrl(read));
  const paths = useLiveJson(pathsUrl({ ...read, collapse }));
  const byModel = byModelOf(all.data);
  const main = byModel[model];
  const error = all.error || paths.error;
  // [removed when published: a note that named a real site or a private business detail]
  // archived month that read refuses, and the card says why in the server's own words, not "couldn't load".
  const archived = all.archived ?? paths.archived ?? null;

  const rowsByLabel = new Map();
  for (const m of shown) {
    for (const r of byModel[m]?.rows ?? []) {
      const k = `${r.channel}|${r.platform ?? ''}`;
      const row = rowsByLabel.get(k) ?? { channel: r.channel, platform: r.platform, by: {}, revenue: {}, assisted: 0 };
      row.by[m] = r.conversions;
      if (m === model) { row.revenue = r.revenue; row.assisted = r.assisted; }
      rowsByLabel.set(k, row);
    }
  }
  const table = [...rowsByLabel.values()].sort((a, b) => (b.by[model] ?? 0) - (a.by[model] ?? 0));
  const tracked = main ? main.conversions - main.no_tracked_visit : 0;
  const revenue = {};
  for (const r of main?.rows ?? []) for (const [c, v] of Object.entries(r.revenue)) revenue[c] = (revenue[c] ?? 0) + v;

  const select = (lbl, value, onChange, options) => (
    <TextField select size="small" label={lbl} value={value} onChange={(e) => onChange(e.target.value)} sx={{ minWidth: 170 }}>
      {options.map(([v, t]) => <MenuItem key={v} value={v}>{t}</MenuItem>)}
    </TextField>
  );

  return (
    <AnalyticsCard
      id="attribution"
      title={W.title}
      chip={{ label: EVIDENCE.measured, title: 'Counted from this site’s own visits' }}
      caption={`${W.subtitle} ${range}.`}
    >
      <Box sx={{ px: PX, pb: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box role="group" aria-label="Filters" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center', pt: 1.5 }}>
          {select(W.modelLabel, model, setModel, MODELS.map((m) => [m, W.models[m]]))}
          {select(W.lookbackLabel, lookback, (v) => setLookback(Number(v)), LOOKBACKS.map((d) => [d, `${d} days`]))}
          {select(W.goalLabel, goal, setGoal, GOALS.map((g) => [g, EVENT_NAMES[g]?.name ?? g]))}
          <FormControlLabel control={<Switch size="small" checked={firstOnly} onChange={(e) => setFirstOnly(e.target.checked)} />} label={W.firstOnly} />
          <ToggleButtonGroup size="small" exclusive value={group} onChange={(_, v) => v && setGroup(v)} aria-label={W.byPlatform}>
            <ToggleButton value="platform">{W.byPlatform}</ToggleButton>
            {/* S15a: by source is Traffic's nine rows (cvl_attribution group=source: AI one row, the paid splits one). */}
            <ToggleButton value="source">{W.bySource}</ToggleButton>
          </ToggleButtonGroup>
        </Box>

        {error ? (
          <Typography variant="body2" role="alert">
            {archived ? archived.line : <>We couldn’t load this for {range} just now. Nothing is lost.</>}
          </Typography>
        ) : !main ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Loading…</Typography>
        ) : (
          <>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
              <Tile title={W.tileCounted} value={fmt(tracked)} note={noVisitNote(main, W)} />
              <Tile title={W.tileRevenue} value={money(revenue)} />
              <Tile title={W.tileCameBack} value={tracked ? pct(main.multi_visit_buyers / tracked) : '—'} note={`${fmt(main.multi_visit_buyers)} of ${fmt(tracked)}`} />
              <Tile title={W.tileVisits} value={fmt(main.avg_visits_to_convert, 1)} />
              <Tile title={W.tileDays} value={fmt(main.avg_days_to_convert, 1)} />
            </Box>

            {main.multi_visit_buyers === 0 ? (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>{W.empty}</Typography>
            ) : null}

            <Box>
              <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 1 }}>
                <Typography variant="subtitle2" component="h3">{W.compareTitle}</Typography>
                <Button size="small" onClick={() => setAllModels((v) => !v)} aria-expanded={allModels}>{allModels ? W.oneModel : W.seeAllModels}</Button>
              </Box>
              <Box tabIndex={0} role="region" aria-label={W.compareTitle} sx={{ overflowX: 'auto', mx: { xs: -2, sm: -2.5 }, ...TABLE_SX, '& table': { minWidth: allModels ? 760 : 0 } }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell sx={{ width: '24%' }}>Source</TableCell>
                      {shown.map((m) => (
                        <TableCell key={m} align="right" sx={{ fontWeight: m === model ? 700 : 400 }}>{W.models[m]}</TableCell>
                      ))}
                      <TableCell align="right">Revenue</TableCell>
                      <TableCell align="right">{W.helped}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {table.map((r) => (
                      <TableRow key={`${r.channel}|${r.platform}`}>
                        <TableCell>{label(r.channel, r.platform)}</TableCell>
                        {shown.map((m) => (
                          <TableCell key={m} align="right" sx={{ fontWeight: m === model ? 700 : 400 }}>{fmt(r.by[m] ?? 0, 2)}</TableCell>
                        ))}
                        <TableCell align="right">{money(r.revenue)}</TableCell>
                        <TableCell align="right">{fmt(r.assisted)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
            </Box>

            <Box>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}>
                <Typography variant="subtitle2" component="h3">{W.pathsTitle}</Typography>
                <FormControlLabel control={<Switch size="small" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />} label={W.mergeRepeats} />
              </Box>
              {(paths.data?.paths ?? []).map((p, i) => (
                <Box key={i} sx={{ borderTop: 1, borderColor: 'divider', py: 1 }}>
                  <Box
                    component="button"
                    type="button"
                    aria-expanded={open === i}
                    onClick={() => setOpen(open === i ? null : i)}
                    sx={{ all: 'unset', cursor: 'pointer', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, width: '100%', '&:focus-visible': { outline: 2, outlineColor: 'primary.main' } }}
                  >
                    <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
                      <PathChips steps={p.steps} />
                      {p.cut ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{W.cut}</Typography> : null}
                    </Box>
                    <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                      {W.buyers}: {fmt(p.buyers)} · {money(p.revenue)} · {W.share}: {pct(p.share)}
                    </Typography>
                  </Box>
                  {open === i ? (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                      <Typography variant="caption" sx={{ color: 'text.secondary', width: '100%' }}>{W.watch}</Typography>
                      {p.session_ids.map((sid, j) => (
                        <Link key={sid} href={replayHref(ws, sid, '')} variant="body2">{`Visit ${j + 1}`}</Link>
                      ))}
                    </Box>
                  ) : null}
                </Box>
              ))}
            </Box>

            {paths.data ? (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                <BarRows title={W.lengthTitle} rows={LENGTH_ORDER.map((k) => ({ k, n: paths.data.length_histogram[k] ?? 0 }))} />
                <BarRows
                  title={W.timeTitle}
                  rows={TIME_ORDER.map((k) => ({ k: k === 'same_day' ? W.sameDay : k, n: paths.data.time_histogram[k] ?? 0 }))}
                />
              </Box>
            ) : null}

            <Box component="ul" sx={{ m: 0, pl: 2.5, color: 'text.secondary', typography: 'caption' }}>
              <li>{W.notVisits}: {fmt(main.not_a_visit_sessions)}</li>
              <li>{W.crossDevice}</li>
            </Box>
          </>
        )}
      </Box>
    </AnalyticsCard>
  );
}

AttributionCard.propTypes = {
  ws: PropTypes.string.isRequired,
  from: PropTypes.string.isRequired,
  to: PropTypes.string.isRequired,
  range: PropTypes.string.isRequired,
};
