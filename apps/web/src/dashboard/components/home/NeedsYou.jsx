import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import AnswerBanner from '../../blocks/AnswerBanner';
import Section from '../../blocks/Section';
import ToDoRow from '../../blocks/ToDoRow';
import { LOOK_C } from '../../../shared-theme/lookC';
import { connectCall } from '../../internals/connect-call';
import { formatRoute } from '../../internals/route';
import { linkRoute, rowStake, showMe, stateLine } from '../../internals/todoView';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * HOME'S TOP 3 (CVL-388 S9): the first three of What to do's To do tab, from the same to-do engine
 * (/connect/todos), each opening that to-do in What to do. Any member reads it: no Ask right needed,
 * so a view-only seat sees the same top 3 as the owner.
 * S9-4 (live audit: "Show me" from Home took two presses): a to-do whose evidence opens exactly goes
 * straight there, its button saying where (Back returns Home); the rest open in What to do.
 */
export const HOME_TOP = 3;
const href = (ws, params = {}) => formatRoute({ page: 'insights', ws, params }, { defaultWs: null });

/** S7-2: one read of the To do tab for Home, shared by its answer banner and this list. */
export function useHomeTodos(ws) {
  const [list, setList] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const load = React.useCallback(async () => {
    if (!ws) return;
    const res = await connectCall(`/connect/todos?ws=${ws}&tab=to_do`);
    if (res.status === 200 && res.body) { setList(res.body); setFailed(false); } else setFailed(true);
  }, [ws]);
  React.useEffect(() => { setList(null); void load(); }, [load]);
  return { list, failed, load };
}

/** S7-2 (Look C layer 1): Home's answer is its top to-do, in that to-do's own words; nothing until it is read. */
export function HomeAnswer({ todos }) {
  const { list, failed } = todos;
  if (failed) return null;
  // CVL-445 (/demo CLS): until the list answers, the banner holds its place, so the numbers below do not jump down
  // when the answer arrives (it was the page's one big layout shift, and its LCP).
  if (!list) return <Box aria-busy="true"><AnswerBanner><Skeleton variant="text" width="70%" /></AnswerBanner></Box>;
  const top = (list.todos ?? [])[0];
  return <AnswerBanner>{top ? (top.title ?? top.problem_key) : 'Nothing needs you right now.'}</AnswerBanner>;
}

HomeAnswer.propTypes = { todos: PropTypes.object.isRequired };

/** CVL-763 follow-up (UX review row 5): is the What to do card drawn? While loading, on a failure and with to-dos.
 *  With none it would repeat the banner's "Nothing needs you right now." above the numbers, so Home leaves it out
 *  (below the numbers, so nothing above them moves when the list answers). */
export const hasNeedsCard = ({ list, failed }) => Boolean(failed || !list || (list.todos ?? []).length > 0);

export default function NeedsYou({ ws, mayTasks = false, todos: shared = null }) {
  const own = useHomeTodos(shared ? null : ws);
  const { list, failed, load } = shared ?? own;

  const total = list?.counts?.to_do ?? 0;
  const aside = total > HOME_TOP ? <Link href={href(ws)} underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: LOOK_C.tap }}>See all {total}</Link> : null;
  let body;
  if (failed) {
    body = (
      <Box>
        <Box sx={{ fontSize: LOOK_C.type.body }}>Couldn’t load what needs you.</Box>
        <Button size="small" variant="outlined" onClick={load} sx={{ mt: 1.25 }}>Try again</Button>
      </Box>
    );
  } else if (!list) {
    body = <Box aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={52} sx={{ mb: 1 }} />)}</Box>;
  } else if (!hasNeedsCard({ list, failed })) {
    return null;
  } else {
    body = (
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
        {(list.todos ?? []).slice(0, HOME_TOP).map((t) => {
          const to = showMe(t, { mayTasks });
          const straight = to?.exact && to.page;
          return (
            <Box component="li" key={t.id}>
              <ToDoRow
                tag={t.tag}
                title={t.title ?? t.problem_key}
                detail={[rowStake(t.finding?.contract), stateLine(t)].filter(Boolean).join(' · ') || null}
                {...(straight ? { actionLabel: to.label } : {})}
                onAction={() => {
                  window.location.hash = straight ? formatRoute({ ...linkRoute(to), ws }, { defaultWs: null }) : href(ws, { focus: t.id });
                }}
              />
            </Box>
          );
        })}
      </Box>
    );
  }
  return (
    <Box data-home="needs-you" sx={{ width: 1 }}>
      <Section title={ROOMS.insights.menu} aside={aside}>{body}</Section>
    </Box>
  );
}

NeedsYou.propTypes = { ws: PropTypes.string, mayTasks: PropTypes.bool, todos: PropTypes.object };
