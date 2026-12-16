/**
 * WHERE A READING GOES WHEN YOU CLICK IT.
 *
 * MEASURED ON PRODUCTION, 2026-08-31, and this file is one half of that fix.
 * Asked four times for a list of replays, Ask ended at "I can't paste the item
 * list here — these readings tell me the count, not the entries", and then told
 * the owner to open a filter that does not exist. The other half is the
 * projection: `cvl_replays_list` declared only `count`, so the rows were in the
 * payload and never in the model's brief. This half is the destination.
 *
 * THE LINK IS BUILT HERE, NOT BY THE MODEL. Same law as the citation itself: a
 * model that could compose a URL for an owner to click is a model that can send
 * them anywhere, and "open the Replays panel and set the rage-click filter" is
 * what it does when it has to describe a destination in prose instead. The id
 * says which record this is; the value says which one; the room is ours.
 *
 * A LINK IS THE EXCEPTION. Most readings are FIGURES, and a figure has nowhere
 * [removed when published: a note that named a real site or a private business detail]
 * everything it does not recognise, and the row renders exactly as it does
 * today. Adding a destination to a figure would send somebody to a room that
 * cannot answer for it.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §5.2.
 */
import type { Citation } from './ask-gate.ts';

/** The dashboard's own hash routes. Kept here so a room rename breaks in one
 *  place rather than in every reader that guessed at a path. */
const ROOM = {
  replays: '/app/#/replays',
  heatmaps: '/app/#/heatmaps',
  errors: '/app/#/errors',
  paths: '/app/#/paths',
  funnels: '/app/#/funnels',
  board: '/app/#/insights', // S9-3: the board is What to do now
} as const;

/** The value rides in a query string and the site wrote it — a path carrying
 *  its own `?` or `#` would otherwise rewrite the destination. */
const q = (key: string, value: string): string => `${key}=${encodeURIComponent(value)}`;

/**
 * The room a reading belongs to, and the one record inside it when the row
 * names one. Matched on the citation id's SHAPE rather than on the tool alone,
 * because one reader answers with several kinds of row: a friction reading
 * carries a label, a path and two counts, and only the path can be opened.
 */
export function readingHref(citation: Pick<Citation, 'id' | 'value' | 'tool'>): string | null {
  const { id, value, tool } = citation;
  if (!value) return null;

  // A recording is the one record this product can open by id.
  if (tool === 'cvl_replays_list' && id.endsWith('_session')) {
    return `${ROOM.replays}?${q('session', value)}`;
  }

  // A page, from whichever reading named it. The paths room is the one that
  // answers "what happens on this page".
  if (id.endsWith('_path') || id.endsWith('_culprit_path')) {
    return `${ROOM.paths}?${q('path', value)}`;
  }

  // The rooms that hold a kind of record but cannot yet be deep-linked to one.
  // Sending somebody to the right room is worth doing; pretending we can select
  // the row for them is not, and a link that lands on nothing is worse than the
  // label alone.
  if (tool === 'cvl_issues_list' || tool === 'cvl_issue_detail') return ROOM.errors;
  if (tool === 'cvl_funnels_list') return ROOM.funnels;
  if (tool === 'cvl_todos_list') return ROOM.board; // CVL-649 S5.3: the To do tab, in What to do
  /*
   * FRICTION CITES THE PAGE IT HAPPENED ON (2026-09-01). A `_path` row is a
   * heatmap address: the reading already names the page, so sending the owner
   * to Paths and asking them to find it again is a step we added. Rows without
   * a path (a form named by its own id, a total) still go to the room.
   */
  if (tool === 'cvl_dead_clicks' || tool === 'cvl_rage_clicks') {
    return id.endsWith('_path') ? `${ROOM.heatmaps}?${q('path', value)}` : ROOM.paths;
  }
  if (tool === 'cvl_form_friction') return ROOM.paths;

  return null;
}
