// The viewer's own four Home tiles (GET/POST /connect/home-tiles, migration
// 0273): their row in this workspace and nobody else's. Until the read answers,
// and when it fails, Home shows its default four — a choice that cannot be
// read is not a reason to hide the numbers.
//
// L11: read through the shared cache (useConnectRead), so going back to Home
// paints the person's own tiles on the first render instead of flashing the
// default four. Only this person's saves change the row, so the kept answer is
// good for 5 minutes, and a save writes its choice into the cache at once.

import * as React from 'react';
import { connectCall } from './connect-call';
import { DEFAULT_TILES, resolveTiles } from './homeTiles';
import { setConnectAnswer, useConnectRead } from './useConnectRead';

const FRESH_MS = 5 * 60_000;
const tilesPath = (ws) => (ws ? `/connect/home-tiles?ws=${ws}` : null);

export function useHomeTiles(ws) {
  const { res } = useConnectRead(tilesPath(ws), { freshMs: FRESH_MS });
  // A save that failed is kept for this visit only, and said so — for the
  // workspace it was made in (held with its ws, so a switch never shows it).
  const [unsavedFor, setUnsavedFor] = React.useState(null); // { ws, tiles }
  const [failedFor, setFailedFor] = React.useState(null); // ws

  const kept = React.useMemo(() => (res?.status === 200 ? resolveTiles(res.body?.tiles) : DEFAULT_TILES), [res]);
  const tiles = unsavedFor?.ws === ws ? unsavedFor.tiles : kept;
  const saveFailed = failedFor === ws;

  /** Shows the choice at once and saves it; a save that fails keeps it for this visit and says so. */
  const save = React.useCallback(
    async (next) => {
      const chosen = resolveTiles(next);
      setUnsavedFor({ ws, tiles: chosen });
      setFailedFor(null);
      const out = await connectCall('/connect/home-tiles', { method: 'POST', body: { ws, tiles: chosen } });
      if (out.status !== 200) {
        setFailedFor(ws);
        return;
      }
      setConnectAnswer(tilesPath(ws), { status: 200, body: { tiles: chosen } });
      setUnsavedFor(null);
    },
    [ws],
  );

  return { tiles, save, saveFailed, clearSaveFailed: () => setFailedFor(null) };
}
