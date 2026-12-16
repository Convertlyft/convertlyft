import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { failureOf } from '../../internals/errorsCopy';
import { useLiveJson } from '../../internals/useLiveJson';
import { formatRoute } from '../../internals/route';
import { optimistic } from '../../internals/undoToasts';
import { CantLoad, RowSkeleton } from '../settings/SettingsRow';
import {
  RULES_NO_RIGHT,
  RULE_KEEP,
  RULE_REMOVE,
  RULE_REMOVE_ASK,
  RULE_REMOVE_FAILED,
  ruleCount,
  ruleRemoved,
  ruleSentence,
} from '../../internals/errorsDetailCopy';

// Settings → Kept out of your numbers → Set-aside errors (Task 19; spec §9.3, Q12;
// a row since the Settings redesign, app audit 2026-09-30). Every rule made with
// "Set aside everything like this", as the plain sentence it was made from, with
// its match count and its date, and a way to remove it. NO PATTERN EDITOR: a rule
// is made from an error's page and only ever removed here.
//
// The count is `error_owner_rules.match_count`, which ingest adds to once per matching EVENT from the
// day the rule was made (packages/db/src/error-ingest.ts) — so it reads "matched N times", never "N
// errors". Removing a rule brings back what it set aside, and says how many issues came back from the
// DELETE's own answer. Reading and removing need the Tasks right, like every route in the room.
//
// The seat comes from the page's one /connect/team read (`you`). While it loads this draws a row
// skeleton — never the full-page placeholder — and when it fails it says so instead of loading forever.

/** The list itself, mounted only for a seat that may read it — so a seat without the right never asks. */
function RulesList({ ws, reload }) {
  const [version, setVersion] = React.useState(0);
  const { data, error } = useLiveJson(`${CONNECT_BASE}/connect/errors/rules?ws=${ws}`, { reread: `${reload}-${version}` });
  const [asking, setAsking] = React.useState(null); // the rule id "Remove" was pressed on
  const [gone, setGone] = React.useState(() => new Set());
  const rules = (Array.isArray(data?.rules) ? data.rules : []).filter((r) => !gone.has(r.id));

  // L8: the rule leaves the list at once and the DELETE goes at once; a refusal puts it back. No
  // Undo: making the rule again would start its count from nothing, and Remove already asks first.
  const remove = (id) => {
    setAsking(null);
    const mark = (on) => setGone((g) => { const n = new Set(g); if (on) n.add(id); else n.delete(id); return n; });
    return optimistic({
      apply: () => mark(true),
      revert: () => mark(false),
      send: () => connectCall(`/connect/errors/rules?ws=${ws}&id=${id}`, { method: 'DELETE', keepalive: true }),
      ok: (res) => res.status === 200,
      refusal: (res) => (res.status === 404 ? RULE_REMOVE_FAILED : failureOf(res)),
      what: 'remove a set-aside rule',
      message: (res) => (Number.isInteger(res.body?.broughtBack) ? ruleRemoved(res.body.broughtBack) : 'Rule removed.'),
    }).then(() => setVersion((v) => v + 1));
  };

  if (error && !data) return <CantLoad />;
  if (!data) return <RowSkeleton lines={2} />;
  return (
    <>
      {rules.length === 0 ? (
        <Typography variant="body2">
          <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
            None yet.
          </Typography>{' '}
          <Link href={formatRoute({ page: 'errors', ws }, {})} underline="always" sx={{ color: 'text.primary', display: { xs: 'inline-flex', md: 'inline' }, alignItems: 'center', minHeight: { xs: 44, md: 0 } }}>
            Go to Errors
          </Link>
        </Typography>
      ) : null}
      <Stack component="ul" spacing={1} sx={{ p: 0, m: 0, listStyle: 'none' }}>
        {rules.map((r) => (
          <Stack component="li" key={r.id} spacing={1} sx={{ py: 1, '& + li': { borderTop: '1px solid', borderColor: 'divider' } }}>
            <Stack sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{ruleSentence(r)}</Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>{ruleCount(r.match_count, r.created_at)}</Typography>
            </Stack>
            {asking === r.id ? (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="caption">{RULE_REMOVE_ASK}</Typography>
                <Button size="small" variant="outlined" color="error" onClick={() => remove(r.id)}>{RULE_REMOVE}</Button>
                <Button color="inherit" size="small" onClick={() => setAsking(null)}>{RULE_KEEP}</Button>
              </Stack>
            ) : (
              <Button size="small" variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setAsking(r.id)}>{RULE_REMOVE}</Button>
            )}
          </Stack>
        ))}
      </Stack>
    </>
  );
}
RulesList.propTypes = { reload: PropTypes.number, ws: PropTypes.string.isRequired };

/** `teamState` is the page's /connect/team read: 'loading' | 'ready' | 'down'. */
export default function SetAsideRules({ ws, you, teamState = 'ready', reload = 0 }) {
  if (teamState === 'down') return <CantLoad />;
  if (teamState === 'loading') return <RowSkeleton lines={2} />;
  const mayAct = you?.role === 'owner' || (you?.rights ?? []).includes('tasks');
  return mayAct ? (
    <RulesList ws={ws} reload={reload} />
  ) : (
    <Typography variant="body2" sx={{ color: 'text.secondary' }}>{RULES_NO_RIGHT}</Typography>
  );
}

SetAsideRules.propTypes = {
  reload: PropTypes.number,
  teamState: PropTypes.oneOf(['loading', 'ready', 'down']),
  ws: PropTypes.string.isRequired,
  you: PropTypes.object,
};
