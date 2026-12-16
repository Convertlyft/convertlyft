// The What to do badge (CVL-388 S9): the site's open To do count, from the to-do engine — the same
// number the room's To do tab says. Re-read when a mark is saved anywhere in the app (todosChanged).
import * as React from 'react';
import { connectCall } from './connect-call';

const EVENT = 'cvl:todos-changed';

/** Say a to-do was marked, so every count re-reads. */
export const todosChanged = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT)); };

/** The open To do count for `ws`; 0 while unknown or when the read fails (a failed read is not a count). */
export function useTodoCount(ws) {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    if (!ws) return undefined;
    let live = true;
    const read = () => connectCall(`/connect/todos?ws=${ws}&tab=to_do`).then((res) => {
      if (live) setN(res.status === 200 ? Number(res.body?.counts?.to_do ?? 0) : 0);
    });
    void read();
    window.addEventListener(EVENT, read);
    return () => { live = false; window.removeEventListener(EVENT, read); };
  }, [ws]);
  return n;
}
