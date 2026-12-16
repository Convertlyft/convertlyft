import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import PlayCircleOutlineRoundedIcon from '@mui/icons-material/PlayCircleOutlineRounded';
import TouchAppOutlinedIcon from '@mui/icons-material/TouchAppOutlined';
import PlaylistAddRoundedIcon from '@mui/icons-material/PlaylistAddRounded';
import DetailPanel from '../../blocks/DetailPanel';
import Section from '../../blocks/Section';
import TooSlowCard from '../TooSlowCard';
import { LOOK_C } from '../../../shared-theme/lookC';
import { useLiveJson } from '../../internals/useLiveJson';
import { windowReady } from '../../internals/data/calendar';
import { span } from '../../internals/homeFormat';
import { tooSlowLine } from '../../internals/analyticsModel';
import { FROM_ADDRESS, pageTypeName } from '../../internals/pageTypesCopy';
import { detailModel, pageTodoText } from '../../internals/pagesModel';
import { visitsHref } from '../../internals/replay-inbox';
import { connectCall } from '../../internals/connect-call';
import { todosChanged } from '../../internals/todoCount';
import { todoTitle } from '../../internals/todoView';
import { PAGE_FORMS } from '../../../../../../packages/db/src/owner-words';

/**
 * A path that wraps only after a "/" (QA: no word split mid-word): a break chance after each slash; a single
 * segment wider than its column is the one case that still breaks inside (break-word, last resort).
 */
export function PathText({ path }) {
  const parts = String(path ?? '').split('/');
  return <>{parts.map((p, i) => (i < parts.length - 1 ? <React.Fragment key={i}>{p}/<wbr /></React.Fragment> : <React.Fragment key={i}>{p}</React.Fragment>))}</>;
}

PathText.propTypes = { path: PropTypes.string };

const ADD_WORDS = { idle: 'Add to What to do', busy: 'Adding…', done: 'Added to What to do', failed: 'Couldn’t add it. Try again' };

// A row naming a page opens that page's own Page detail (Journeys' PathCard did the same); 44 px tall on a phone.
function Moves({ title, rows, none, onOpen }) {
  return (
    <Box component="section" data-block="moves" sx={{ display: 'grid', gap: 0.5 }}>
      <Box component="h3" sx={{ m: 0, fontSize: LOOK_C.type.body, fontWeight: 650 }}>{title}</Box>
      {rows.length === 0 ? <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{none}</Box> : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.25 }}>
          {rows.map((r) => (
            <Box component="li" key={r.label} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, fontSize: LOOK_C.type.body }}>
              {r.path && onOpen ? (
                <Link component="button" onClick={() => onOpen(r.path)} underline="hover" sx={{ textAlign: 'left', overflowWrap: 'break-word', fontSize: LOOK_C.type.body, minHeight: { xs: 44, sm: 0 }, minWidth: { xs: 44, sm: 0 } /* a page named "/" is one character: still 44 px to tap */ }}><PathText path={r.label} /></Link>
              ) : <Box component="span" sx={{ overflowWrap: 'anywhere' }}>{r.label}</Box>}
              <Box component="span" sx={{ flexShrink: 0 }}>{r.n}</Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

Moves.propTypes = { title: PropTypes.string.isRequired, rows: PropTypes.array.isRequired, none: PropTypes.string.isRequired, onOpen: PropTypes.func };

// CVL-405 + owner Q21 (grill 10-17, "forms → page detail"): the page's counted forms, moved here from Traffic's
// "What people did" (pagesModel detailModel). Words wrap; nothing is cut off on a phone.
function Forms({ rows }) {
  return (
    <Box component="section" data-block="page-forms" sx={{ display: 'grid', gap: 0.5 }}>
      <Box component="h3" sx={{ m: 0, fontSize: LOOK_C.type.body, fontWeight: 650 }}>{PAGE_FORMS.title}</Box>
      {rows.length === 0 ? <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary', overflowWrap: 'anywhere' }}>{PAGE_FORMS.none}</Box> : (<>
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
          {rows.map((r) => (
            <Box component="li" key={r.name} sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2, fontSize: LOOK_C.type.body }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{r.name}</Box>
              <Box component="span" sx={{ overflowWrap: 'anywhere' }}>{r.line}</Box>
            </Box>
          ))}
        </Box>
        <Box component="p" sx={{ m: 0, fontSize: LOOK_C.type.small, color: 'text.secondary', overflowWrap: 'anywhere' }}>{PAGE_FORMS.caption}</Box>
      </>)}
    </Box>
  );
}

Forms.propTypes = { rows: PropTypes.array.isRequired };

/**
 * What Page detail shows for one /page-detail answer, from the payload alone (rendered in tests as in the browser):
 * views, leave rate against its norm, the top next pages and where visits came from, and the three ways to act.
 */
export function PageDetailBody({ d, path, ws, from, to, onHeatmap, onOpen, add = 'idle', onAdd, rangeKey, onRangeChange }) {
  const btn = { justifyContent: 'flex-start', minHeight: LOOK_C.tap, borderRadius: LOOK_C.radius.control, textTransform: 'none' };
  const actions = (withAdd) => (
    <Box sx={{ display: 'grid', gap: 1 }}>
      <Button variant="outlined" href={visitsHref(ws, { path, window: { from, to } })} startIcon={<PlayCircleOutlineRoundedIcon />} sx={btn}>
        Watch visits that left here
      </Button>
      <Button variant="outlined" onClick={() => onHeatmap(path)} startIcon={<TouchAppOutlinedIcon />} sx={btn}>Open heatmap</Button>
      {withAdd ? (
        <Button variant="outlined" onClick={onAdd} disabled={add === 'busy' || add === 'done'} startIcon={<PlaylistAddRoundedIcon />} sx={btn}>
          {ADD_WORDS[add] ?? ADD_WORDS.idle}
        </Button>
      ) : null}
    </Box>
  );
  // CVL-405: the type as Journeys named it — the owner's own type by name; one read from the address alone says so.
  const head = (type, fromAddress = false) => (
    <Box>
      <Box sx={{ fontSize: LOOK_C.type.title, fontWeight: 650, overflowWrap: 'break-word' }}><PathText path={path} /></Box>
      {type ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.75, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
          <span>{type}</span>
          {fromAddress ? <Box component="span" data-from-address sx={{ fontStyle: 'italic' }}>{FROM_ADDRESS}</Box> : null}
        </Box>
      ) : null}
    </Box>
  );
  // A read refused for time (TIME_BOXED): said, with yesterday as the way out, as on every room.
  if (d?.refused) {
    return <Box sx={{ display: 'grid', gap: 2 }}>{head(null)}<TooSlowCard line={tooSlowLine(from, to)} read={d} rangeKey={rangeKey} onRangeChange={onRangeChange} />{actions(false)}</Box>;
  }
  if (!d) return <Box sx={{ display: 'grid', gap: 1.5 }}>{head(null)}{[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={44} />)}</Box>;
  const m = detailModel(d);
  if (!m) {
    return <Box sx={{ display: 'grid', gap: 2 }}>{head(null)}<Box sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{`No views of this page in ${span(from, to)}.`}</Box>{actions(false)}</Box>;
  }
  return (
    <Box data-panel="page" sx={{ display: 'grid', gap: 2 }}>
      {head(d.page.custom ?? pageTypeName(d.page.type), Boolean(d.page.fromAddress))}
      <Box sx={{ display: 'grid', gap: 0.5, fontSize: LOOK_C.type.body }}>
        <Box sx={{ fontWeight: 600 }}>{m.views}</Box>
        <Box>{m.leave}</Box>
      </Box>
      <Moves title="Next page" rows={m.next} none="No page after this one in these days." onOpen={onOpen} />
      <Moves title="Came from" rows={m.came} none="No page before this one in these days." onOpen={onOpen} />
      <Forms rows={m.forms} />
      {actions(true)}
    </Box>
  );
}

PageDetailBody.propTypes = {
  add: PropTypes.oneOf(['idle', 'busy', 'done', 'failed']),
  d: PropTypes.object,
  from: PropTypes.string,
  onAdd: PropTypes.func,
  onHeatmap: PropTypes.func.isRequired,
  onOpen: PropTypes.func,
  onRangeChange: PropTypes.func,
  path: PropTypes.string.isRequired,
  rangeKey: PropTypes.string,
  to: PropTypes.string,
  ws: PropTypes.string,
};

/**
 * PAGE DETAIL (CVL-388 S15b): ONE panel for one page, opened from any room by the route's ?page= (Dashboard draws
 * it over whatever is on screen). Reads GET /page-detail for the chosen days while open.
 */
export default function PageDetail({ ws, cal, rangeKey, custom, rosterStatus, path, onClose, onNavigate, onRangeChange, onOpen, inline = false }) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const url = path && windowReady(cal, rosterStatus) ? `/page-detail?ws=${ws}&from=${from}&to=${to}&path=${encodeURIComponent(path)}` : null;
  const { data, error } = useLiveJson(url);
  const [add, setAdd] = React.useState('idle');
  React.useEffect(() => setAdd('idle'), [ws, path]);
  const onAdd = async () => {
    setAdd('busy');
    // The page's own key makes a second add the same to-do, not a copy (POST /connect/todos/add).
    const res = await connectCall('/connect/todos/add', { method: 'POST', body: { ws, title: todoTitle(pageTodoText(data)), key: `page:${path}` } });
    if (res.status !== 200) return setAdd('failed');
    setAdd('done');
    todosChanged();
  };
  const body = error && !data ? (
    <Box sx={{ fontSize: LOOK_C.type.body }}>Couldn’t load this page just now. Nothing you did caused it.</Box>
  ) : (
    <PageDetailBody d={data ?? null} path={path ?? ''} ws={ws} from={from} to={to} add={add} onAdd={onAdd}
      onHeatmap={(p) => onNavigate('heatmaps', { path: p })} onOpen={onOpen} rangeKey={rangeKey} onRangeChange={onRangeChange} />
  );
  // Traffic › Pages on a wide screen: a column in the page (app-04), nothing to close.
  if (inline) return <Box data-block="page-detail-column"><Section title="Page detail">{body}</Section></Box>;
  return <DetailPanel open={Boolean(path)} title="Page detail" onClose={onClose}>{body}</DetailPanel>;
}

PageDetail.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  inline: PropTypes.bool,
  onClose: PropTypes.func,
  onNavigate: PropTypes.func.isRequired,
  onOpen: PropTypes.func,
  onRangeChange: PropTypes.func,
  path: PropTypes.string,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  ws: PropTypes.string,
};
