import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Snackbar from '@mui/material/Snackbar';
import CloseIcon from '@mui/icons-material/Close';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableContainer from '@mui/material/TableContainer';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { GRID_COLUMNS, JUDGEMENTS, MODEL_CHIP, NOT_MEASURED, cellText, keptValues, pageTypeOf, pageTypeText, servedAndRendered } from './expert-rows';
import SeoLighthouse from './SeoLighthouse';
import TypeChip from '../components/page-types/TypeChip';
import TypeEditMenu from '../components/page-types/TypeEditMenu';
import { CONNECT_BASE } from '../internals/channels-logic';
import { connectCall } from '../internals/connect-call';
import { useLiveJson } from '../internals/useLiveJson';
import { mayActOf, setByLine } from '../internals/pageTypesPage';
import { useCustomTypes } from '../internals/pageTypesCustom';
import {
  NEEDS_YOU_LEAD, NOT_SORTED_WORDS, NO_FACTS_FOR_TYPE, PAGE_TYPE_HEADING, PUT_BACK, UNDO_WORD, appliedLine, markedAs, markedAsName,
  pageTypeName, setFailure, inTypeOrder, undoFailure, underParent, whyFor,
} from '../internals/pageTypesCopy';

/**
 * S23 — ONE ROW OF A CRAWL, OPENED: every field the crawler stored for it, and
 * the page as the server sent it beside the page a browser built (crawler S19).
 *
 * The grid answers "which row"; this answers "and everything about it". Each
 * grid column is here in the same words, then what a column cannot hold: the
 * lists (headers, redirects, links, files, accessibility failures), the
 * served-versus-rendered comparison, the model's answers with their chip, and
 * the values the crawler kept for this page's findings.
 */

/** Lists are long on real pages; the panel shows the first of them and says how many more. */
const LIST_SHOWN = 25;

function Section({ title, note, children }) {
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="subtitle2" component="h3">{title}</Typography>
      {note ? <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{note}</Typography> : null}
      <Box sx={{ mt: 1 }}>{children}</Box>
    </Box>
  );
}
Section.propTypes = { title: PropTypes.string.isRequired, note: PropTypes.string, children: PropTypes.node };

function Pairs({ pairs }) {
  return (
    <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 1, m: 0 }}>
      {pairs.map(([label, value]) => (
        <Box key={label}>
          <Typography component="dt" variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{label}</Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, fontFamily: 'fontFamilyMono', overflowWrap: 'anywhere' }}>{value}</Typography>
        </Box>
      ))}
    </Box>
  );
}
Pairs.propTypes = { pairs: PropTypes.array.isRequired };

function Lines({ items, empty }) {
  if (!items.length) return <Typography variant="body2" sx={{ color: 'text.secondary' }}>{empty}</Typography>;
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
      {items.slice(0, LIST_SHOWN).map((item, i) => (
        <Typography key={i} component="li" variant="body2" sx={{ fontFamily: 'fontFamilyMono', overflowWrap: 'anywhere' }}>{item}</Typography>
      ))}
      {items.length > LIST_SHOWN ? (
        <Typography component="li" variant="body2" sx={{ color: 'text.secondary' }}>{`and ${items.length - LIST_SHOWN} more`}</Typography>
      ) : null}
    </Box>
  );
}
Lines.propTypes = { items: PropTypes.array.isRequired, empty: PropTypes.string.isRequired };

const groupPairs = (row, group, ctx) =>
  GRID_COLUMNS.filter((c) => c.group === group && c.key !== 'url' && c.key !== 'pageType').map((c) => [c.label, cellText(c, row, ctx)]);

/**
 * PT7 — a page that needs you: BOTH types, each with its name and what the page shows for it (page
 * facts only), in the fixed type order and drawn alike, so nothing hints which reading came from
 * where or which is likelier.
 */
function BothReadings({ t }) {
  const types = inTypeOrder(t.candidates).filter((c) => pageTypeName(c));
  return (
    <>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{NEEDS_YOU_LEAD}</Typography>
      <Box component="ul" sx={{ m: 0, mt: 1, p: 0, listStyle: 'none', display: 'grid', gap: 1 }}>
        {types.map((c) => (
          <Box
            component="li" key={c} data-reading=""
            sx={{ border: 1, borderColor: 'divider', bgcolor: 'action.hover', borderRadius: 1, px: 1.5, py: 1 }}
          >
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{pageTypeName(c)}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{whyFor(t.facts, c) || NO_FACTS_FOR_TYPE}</Typography>
          </Box>
        ))}
      </Box>
    </>
  );
}
BothReadings.propTypes = { t: PropTypes.object.isRequired };

/** The address's path, as the store keys it near enough for a label ("/services/power"). */
const pathOf = (url) => {
  try { return new URL(url).pathname || '/'; } catch { return String(url ?? ''); }
};

/**
 * PT5 — the reading: the type, its status, and why, in page facts. A nameless one is the chip alone.
 * PT9 — who set a Confirmed type; and for a seat with the Tasks right (in a store-typed crawl), the
 * type is changed here, through the room's own menu.
 */
function PageTypeDetail({ t, path, team, editable, onSetType, custom = [] }) {
  const why = t.type ? whyFor(t.facts, t.type) : '';
  const name = pageTypeText(t);
  const who = setByLine(t, team);
  return (
    <>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        {editable
          ? (
            <TypeEditMenu
              path={path} type={t.type} first={t.status === 'needs_you' ? t.candidates : null} mayAct onPick={(type, how, c) => onSetType?.(type, how, c)}
              custom={custom} customId={t.customType?.id ?? null} customName={t.customType?.name ?? null}
            />
          )
          : name === '—' ? null : <Typography variant="body2">{name}</Typography>}
        <TypeChip status={t.status} />
        {who ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{who}</Typography> : null}
        {t.customType && t.type ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{underParent(t.type)}</Typography> : null}
      </Stack>
      {why ? <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{why}</Typography> : null}
      {t.status === 'needs_you' && t.candidates ? <BothReadings t={t} /> : null}
      {t.status === 'not_sorted' && NOT_SORTED_WORDS[t.notSortedReason] ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{NOT_SORTED_WORDS[t.notSortedReason]}</Typography>
      ) : null}
    </>
  );
}
PageTypeDetail.propTypes = {
  custom: PropTypes.array,
  editable: PropTypes.bool,
  onSetType: PropTypes.func,
  path: PropTypes.string,
  t: PropTypes.object.isRequired,
  team: PropTypes.object,
};

const UNDO_MS = 8_000;
// The question after a change is fetched the first time there is one.
const SimilarFlow = React.lazy(() => import('../components/page-types/SimilarFlow'));

/**
 * The drawer, around the body below. PT9: a page's type changed here is sent at once (POST
 * /connect/page-types/set) with an Undo on the toast, like the Page types room; the grid's row takes
 * the new type at once (`onPageType`), and "Are all pages under …?" follows when it may.
 */
export default function SeoRowDetail({ row, crawler = null, onClose, ws = null, runId = null, onPageType = undefined }) {
  const titleId = React.useId();
  // Read only while a row is open: a closed drawer asks nothing.
  const { data: team } = useLiveJson(ws && row ? `${CONNECT_BASE}/connect/team?ws=${ws}` : null);
  const [toast, setToast] = React.useState(null);
  const [suggest, setSuggest] = React.useState(null);
  const url = row?.url;
  React.useEffect(() => { setSuggest(null); }, [url]);

  // PT24: the site's own types, read only while a row is open; picking one sends its id.
  const custom = useCustomTypes(ws && row ? ws : null);
  const setType = async (type, how = {}, customId = null) => {
    const before = row.pageType ?? null;
    const c = customId ? custom.find((x) => x.id === customId) ?? null : null;
    const res = await connectCall('/connect/page-types/set', {
      method: 'POST', body: { ws, paths: [row.url], type, ...(c ? { custom_type_id: c.id } : {}) },
    });
    if (res.status !== 200 || !res.body?.batch_id) { setToast({ message: setFailure(res), key: Date.now() }); return; }
    if (!res.body.changed?.length) return;
    onPageType?.(row.url, {
      type, status: 'confirmed', candidates: null, notSortedReason: null, facts: before?.facts ?? {},
      setBy: team?.you?.role === 'owner' ? 'you' : 'teammate', setByUser: team?.you?.user_id ?? null, setByLabel: null,
      ...(c ? { customType: { id: c.id, name: c.name } } : {}),
    });
    setToast({
      message: c ? markedAsName(pathOf(row.url), c.name) : markedAs(pathOf(row.url), type), undo: { batchId: res.body.batch_id, url: row.url, before },
      keyboard: Boolean(how.keyboard), key: Date.now(),
    });
    setSuggest(res.body.suggest ?? null);
  };
  const undo = async () => {
    const u = toast?.undo;
    setToast(null);
    if (!u) return;
    const res = await connectCall('/connect/page-types/undo', { method: 'POST', body: { ws, batch_id: u.batchId } });
    if (res.status === 200) {
      if (u.url) onPageType?.(u.url, u.before);
      setSuggest(null);
    }
    setToast({ message: res.status === 200 ? PUT_BACK : undoFailure(res), key: Date.now() });
  };
  const applied = ({ batchId, changed, suggest: s }) => {
    setSuggest(null);
    setToast({ message: appliedLine(s, changed.length), undo: { batchId }, keyboard: true, key: Date.now() });
  };

  if (!row) return null;
  return (
    <>
      <Drawer
        anchor="right" open onClose={onClose}
        slotProps={{ paper: { 'aria-labelledby': titleId, sx: { width: { xs: '100%', sm: 560 }, maxWidth: '100%' } } }}
      >
        <RowDetailBody
          row={row} crawler={crawler} onClose={onClose} ws={ws} runId={runId} titleId={titleId} team={team}
          onSetType={setType}
          customTypes={custom}
          similar={ws && suggest ? (
            <React.Suspense fallback={null}>
              <SimilarFlow ws={ws} suggest={suggest} onApplied={applied} onDismiss={() => setSuggest(null)} />
            </React.Suspense>
          ) : null}
        />
      </Drawer>
      <Snackbar
        key={toast?.key}
        open={Boolean(toast)}
        autoHideDuration={toast?.keyboard ? null : UNDO_MS}
        onClose={(_e, reason) => { if (reason !== 'clickaway') setToast(null); }}
        message={toast?.message}
        action={toast?.undo ? (
          <Button size="small" color="inherit" onClick={undo} sx={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}>{UNDO_WORD}</Button>
        ) : null}
      />
    </>
  );
}

/** Everything about one row. Exported apart from the drawer so a static render (and axe) can reach it. */
export function RowDetailBody({ row, crawler = null, onClose, ws = null, runId = null, titleId, team = null, onSetType, similar = null, customTypes = [] }) {
  const ctx = { crawler };
  const served = servedAndRendered(row, crawler);
  const kept = keptValues(row, crawler);
  const pageType = pageTypeOf(row);
  const read = row.bodyAudited !== false;
  const headers = row.headers && typeof row.headers === 'object' ? Object.entries(row.headers).map(([k, v]) => `${k}: ${v}`) : [];
  // The crawler's AxeViolationDetail: rule id, its help line, the offending elements.
  const axe = Array.isArray(row.axeViolations)
    ? row.axeViolations.map((v) => `${v?.id ?? 'rule'}${v?.help ? ` — ${v.help}` : ''}${Array.isArray(v?.nodes) ? ` (${v.nodes.length} element${v.nodes.length === 1 ? '' : 's'})` : ''}`)
    : [];
  const files = Array.isArray(row.resources) ? row.resources.map((r) => (typeof r === 'string' ? r : `${r?.type ?? 'file'} ${r?.url ?? ''}${r?.status != null ? ` (${r.status})` : ''}`)) : [];
  // The crawler's full link records (S8): where on the page, the anchor text,
  // nofollow. `links` is the same list as bare addresses, for a row that has
  // no records.
  const links = Array.isArray(row.linkRecords) && row.linkRecords.length > 0
    ? row.linkRecords.map((l) => `${l?.href ?? ''} · “${l?.anchor ?? ''}” · ${l?.position ?? 'other'}${l?.isNofollow ? ' · nofollow' : ''}`)
    : (Array.isArray(row.links) ? row.links.map(String) : []);

  const custom = [
    ...(Array.isArray(row.extractions) ? row.extractions : []),
    ...(Array.isArray(row.searches) ? row.searches : []),
  ].map((e) => `${e?.name ?? 'rule'}: ${e?.error ? `could not be read (${e.error})` : e?.count == null ? NOT_RECORDED : `${e.count}${Array.isArray(e?.values) && e.values.length ? ` · ${e.values.slice(0, 3).join(' | ')}` : ''}`}`);

  return (
    <>
      <Box sx={{ p: 2, pb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography id={titleId} variant="subtitle1" component="h2" sx={{ overflowWrap: 'anywhere' }}>{row.url}</Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {`HTTP ${row.statusCode ?? NOT_MEASURED} · ${row.resourceType ?? 'kind not recorded'} · row ${row.rowSeq ?? '—'} of this crawl`}
            </Typography>
          </Box>
          <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Stack>
      </Box>
      <Box sx={{ px: 2, pb: 3, overflowY: 'auto' }}>
        <Stack spacing={2.5} divider={<Divider flexItem />}>
          <Section title={PAGE_TYPE_HEADING}>
            <PageTypeDetail
              t={pageType}
              path={pathOf(row.url)}
              team={team}
              editable={Boolean(ws && pageType.store && pageType.status && mayActOf(team))}
              onSetType={onSetType}
              custom={customTypes}
            />
            {similar}
          </Section>
          <Section title="Address and response"><Pairs pairs={groupPairs(row, 'address', ctx)} /></Section>
          <Section title="Title and headings"><Pairs pairs={groupPairs(row, 'content', ctx)} /></Section>

          <Section
            title="As served, and as a browser built it"
            note={served.decision ? served.decision.sentence : 'This crawl did not record whether a browser loaded this page.'}
          >
            {served.rows.length > 0 ? (
              <TableContainer sx={{ overflowX: 'auto' }}>
              <Table size="small" aria-label="Served and rendered">
                <TableHead>
                  <TableRow><TableCell>Comparison</TableCell><TableCell>Answer</TableCell><TableCell>What the crawler kept</TableCell></TableRow>
                </TableHead>
                <TableBody>
                  {served.rows.map((r) => (
                    <TableRow key={r.issue}>
                      <TableCell>{r.title}</TableCell>
                      <TableCell>{r.answer}</TableCell>
                      <TableCell sx={{ overflowWrap: 'anywhere' }}>{r.value ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </TableContainer>
            ) : null}
            <Box sx={{ mt: 1 }}><Pairs pairs={served.measures.map((m) => [m.label, m.value])} /></Box>
            {!served.compared ? (
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
                The served and rendered page were not compared here, so none of the above is a “same”.
              </Typography>
            ) : null}
            {served.withheld > 0 ? (
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
                {`${served.withheld} more comparison${served.withheld === 1 ? ' is' : 's are'} not shown: not yet proven on this crawl.`}
              </Typography>
            ) : null}
          </Section>

          <Section title="Speed, as the crawler measured it" note="One load by the crawler, not visitors’ own timings.">
            <Pairs pairs={groupPairs(row, 'speed', ctx)} />
          </Section>

          {/* P9 — Google's Lighthouse on this page, only on a press; only for a page that was read. */}
          {ws && runId && read && typeof row.url === 'string' ? (
            <Section title="Google’s speed test (Lighthouse)" note="Runs only when you press it. Google’s lab, not visitors’ own timings.">
              <SeoLighthouse key={row.url} ws={ws} run={runId} url={row.url} />
            </Section>
          ) : null}

          <Section title="Estimates" note="Our estimates for this page. They raise no issue.">
            <Pairs pairs={JUDGEMENTS.map((j) => [j.label, cellText(GRID_COLUMNS.find((c) => c.key === j.key), row, ctx)])} />
            <Chip size="small" variant="outlined" label={MODEL_CHIP} sx={{ mt: 1 }} />
          </Section>

          <Section
            title="Values kept for this page’s issues"
            note="What the crawler found on this page, where it kept the value. Pick an issue on the grid for every page it is on."
          >
            <Lines items={kept.shown.map((k) => `${k.title}: ${k.value}`)} empty="The crawler kept no value for an issue shown on this page." />
            {kept.withheld > 0 ? (
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
                {`${kept.withheld} more not shown: we have not checked the wording against what the check measures yet.`}
              </Typography>
            ) : null}
          </Section>

          <Section title="Links and files"><Pairs pairs={groupPairs(row, 'links', ctx)} /></Section>
          <Section title="Links out">
            <Lines items={read ? links : []} empty={read ? 'This page links nowhere.' : 'Not read as a page, so its links were not read.'} />
          </Section>
          <Section title="Files referenced">
            <Lines items={read ? files : []} empty={read ? 'No file was recorded for this page.' : 'Not read as a page.'} />
          </Section>
          <Section title="Accessibility rule failures" note="From a browser’s accessibility run, only where a browser loaded the page.">
            <Lines items={axe} empty={row.renderDecision === 'rendered' ? 'None.' : 'Not measured: no browser loaded this page.'} />
          </Section>
          <Section title="Redirect chain">
            <Lines items={Array.isArray(row.redirectChain) ? row.redirectChain.map(String) : []} empty="No redirect." />
          </Section>
          <Section title="Response headers">
            <Lines items={headers} empty="No header was recorded." />
          </Section>
          {custom.length > 0 ? (
            <Section title="Your custom rules on this page" note="The first values each rule found, with its count.">
              <Lines items={custom} empty="" />
            </Section>
          ) : null}
        </Stack>
      </Box>
    </>
  );
}

const ROW_PROPS = {
  /** The crawl's own build verdict (`summary.crawler`), for the two gates. */
  crawler: PropTypes.object,
  onClose: PropTypes.func.isRequired,
  /** P9 — the workspace and the crawl (`seo_audit_runs.id`), for Google's speed test; without both it is not offered. */
  ws: PropTypes.string,
  runId: PropTypes.string,
};
RowDetailBody.propTypes = {
  row: PropTypes.object.isRequired,
  ...ROW_PROPS,
  /** The heading's id, which names the drawer (its aria-labelledby). */
  titleId: PropTypes.string,
  /** PT9: /connect/team, for who may change the type and who set it. */
  team: PropTypes.object,
  onSetType: PropTypes.func,
  /** PT24: the site's own types, for the menu. */
  customTypes: PropTypes.array,
  similar: PropTypes.node,
};

SeoRowDetail.propTypes = {
  /** One crawler row as the door hands it, or null for closed. */
  row: PropTypes.object,
  /** The crawl's own build verdict (`summary.crawler`), for the two gates. */
  crawler: PropTypes.object,
  onClose: PropTypes.func.isRequired,
  ws: PropTypes.string,
  runId: PropTypes.string,
  /** PT9: the grid's row takes a type changed here, (url, pageType). */
  onPageType: PropTypes.func,
};
