import * as React from 'react';

// WHAT ASK REMEMBERS, ON THE PAGE (T4.3). The ledger is workspace-scoped, so
// this loads with the workspace and refreshes after every turn — a turn may
// have kept a note. Delete is a decision, not a suggestion: the row goes, the
// list re-reads, and nothing puts it back.
//
// `notes: null` means "not loaded yet"; `[]` means "loaded, nothing kept".
// Different facts, different sentences on the panel.

export function useAskMemory({ ws, list, forget }) {
  const [notes, setNotes] = React.useState(null);
  const [failed, setFailed] = React.useState(false);

  const refresh = React.useCallback(async () => {
    if (!ws) return;
    let res;
    try {
      res = await list(ws);
    } catch {
      res = { status: 0, body: null };
    }
    if (res.status !== 200 || !res.body) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setNotes(Array.isArray(res.body.notes) ? res.body.notes : []);
  }, [list, ws]);

  const remove = React.useCallback(
    async (id) => {
      if (!ws || !id) return false;
      let res;
      try {
        res = await forget(ws, id);
      } catch {
        res = { status: 0, body: null };
      }
      const gone = res.status === 200 && Number(res.body?.deleted) > 0;
      // Re-read rather than splice: the list on screen is what the server
      // holds, never what the page believes it did.
      await refresh();
      return gone;
    },
    [forget, refresh, ws],
  );

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  return { notes, failed, refresh, remove };
}
