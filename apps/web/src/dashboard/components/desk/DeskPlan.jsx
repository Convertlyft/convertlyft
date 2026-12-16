import * as React from 'react';
import PropTypes from 'prop-types';
import { DESK, TODO_WORDS } from '../../../../../../packages/db/src/owner-words';
import { connectCall } from '../../internals/connect-call';
import { todosChanged } from '../../internals/todoCount';
import { rowStake, stateLine } from '../../internals/todoView';

// Persona round 2, 17 Nov ("Sam would leave with notes, not a plan"; ux2-1, sam-1, pu-7, research P0): This week, the
// Overview's plan. It is the top of What to do (the to-do engine's own order, kept on the server and re-checked), where
// the AI's "Do this week" changes land; each can be ticked ("I fixed it"), put off ("Later") or opened in What to do,
// with the marks What to do itself makes (/connect/todos/mark).
export const PLAN_TOP = 3;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

export function PlanBody({ ws, todos, canMark = false, onShow }) {
  const { list, failed, load } = todos;
  const [busy, setBusy] = React.useState(null);
  // ux3 major 5: a mark says how it went, as What to do does (its words), in a status line that stays put.
  const [note, setNote] = React.useState('');
  const mark = async (t, m, e) => {
    if (busy) return;
    const pane = e?.currentTarget?.closest('[data-pane]');
    setBusy(t.id);
    const r = await connectCall('/connect/todos/mark', { method: 'POST', body: { ws, id: t.id, mark: m } });
    setBusy(null);
    const label = m === 'fix_claimed' ? TODO_WORDS.fixClaimed : TODO_WORDS.later;
    if (r.status === 200) setNote([fill(DESK.plan.marked, { title: t.title ?? t.problem_key, mark: label }), m === 'fix_claimed' ? TODO_WORDS.fixClaimedNote : null].filter(Boolean).join(' '));
    else if (r.status === 409) setNote(TODO_WORDS.markChanged);
    else { setNote(DESK.plan.notSaved); return; }
    todosChanged();
    await load();
    // rc4 M4: the row may have left the list with the button pressed; focus stays in this pane
    setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) pane?.focus(); }, 0);
  };
  const rows = (list?.todos ?? []).slice(0, PLAN_TOP);
  const total = list?.counts?.to_do ?? rows.length;
  let body = null;
  if (failed) body = <><p className="empty" role="alert">{DESK.plan.failed}</p><button type="button" className="btn sm" onClick={load}>{DESK.plan.retry}</button></>;
  else if (list && !rows.length) body = <p className="empty">{DESK.plan.empty}</p>;
  else if (list) {
    body = (
      <>
        <ol>
          {rows.map((t, i) => {
            const title = t.title ?? t.problem_key;
            // ux3 major 1: the change to make comes up from Show me, under what is wrong; one line each, whole on hover.
            const change = t.finding?.contract?.do;
            const detail = [change ? fill(DESK.plan.do, { do: change }) : null, rowStake(t.finding?.contract), stateLine(t)].filter(Boolean).join(' · ');
            return (
              <li key={t.id} data-todo={t.id}>
                <span className="n" aria-hidden="true">{i + 1}</span>
                <div className="what"><b title={title}>{title}</b>{detail ? <small title={detail}>{detail}</small> : null}</div>
                <div className="acts">
                  {canMark ? (
                    <>
                      <button type="button" className="btn sm" aria-disabled={busy === t.id || undefined} onClick={(e) => mark(t, 'fix_claimed', e)}>{TODO_WORDS.fixClaimed}</button>
                      <button type="button" className="btn sm" aria-disabled={busy === t.id || undefined} onClick={(e) => mark(t, 'later', e)}>{TODO_WORDS.later}</button>
                    </>
                  ) : null}
                  <button type="button" className="lnk" onClick={() => onShow('insights', { focus: t.id })}>{DESK.showMe}</button>
                </div>
              </li>
            );
          })}
        </ol>
      </>
    );
  }
  return (
    <div className="plan" aria-busy={!list && !failed ? 'true' : undefined}>
      {body}
      <div className="plan-foot">
        <p className="plan-note" role="status">{note}</p>
        {!note && rows.length > 0 && total > rows.length ? <button type="button" className="lnk all" onClick={() => onShow('insights')}>{fill(DESK.plan.all, { n: total })}</button> : null}
      </div>
    </div>
  );
}
PlanBody.propTypes = { ws: PropTypes.string.isRequired, todos: PropTypes.object.isRequired, canMark: PropTypes.bool, onShow: PropTypes.func.isRequired };
