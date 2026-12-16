/**
 * WHAT THE WATCHER SAW — the reading half of §8.
 *
 * `scripts/watch-sweep.ts` runs every five minutes, pays no model, and writes a
 * row the moment a deterministic rule trips. This is the other end: the reading
 * that puts those rows in front of whoever asks — the assistant, the REST API,
 * the home page's strip through its own copy of the same predicate.
 *
 * IT IS IN ASK'S DETERMINISTIC FLOOR (`ASK_DEFAULT_TOOLS`), which is the point.
 * The complaint in §1 was that Ask opens knowing nothing: `cvl_recall` returns
 * zero rows and the conversation starts from a blank where the owner expected
 * continuity. One local query against our own database — no vendor call, no
 * credit — means it now opens knowing what broke overnight.
 *
 * IT REPORTS, IT DOES NOT CONCLUDE. Every string here is the trigger's own
 * `what`, phrased by `watch-rules.ts` out of arithmetic. Turning a trip into
 * advice is the model's job, under voice.md, with the readings in front of it.
 */
import { openTrips } from '../../../../packages/db/src/watch-store';
import { watchRuleName } from '../../../../packages/db/src/watch-rules';
import { spec, type McpTool, type ToolContext } from '../registry';
import { todoList } from './todos';

export const watch: McpTool = {
  ...spec('cvl_watch'),
  async run(ctx: ToolContext) {
    const trips = await openTrips(ctx.db, ctx.workspaceId);
    // CVL-388 S9: an alias of cvl_todos_list with area urgent — the same trips as to-dos, with the
    // owner's marks — beside the keys this tool always answered with.
    const urgent = await todoList(ctx.db, ctx.workspaceId, 'to_do', 'urgent');
    return {
      ...urgent,
      evidence: 'measured',
      open: trips.length,
      // `rule` IS THE PHRASE, `kind` IS THE MACHINE TOKEN, and the citation
      // reads the phrase (R1). This is the rule `ask-metrics.ts` states at
      // length: a reader publishes the words beside the enum rather than the
      // rendering inventing them, so no owner ever meets `tag_quiet`.
      trips: trips.map((t) => ({ kind: t.kind, rule: watchRuleName(t.kind), what: t.what, since: t.first_seen_at })),
      // NOT "nothing is wrong". The watcher sees what its rules cover and
      // nothing else, and a quiet sweep is not a clean site.
      ...(trips.length === 0
        ? { limit: 'Nothing the watcher covers is tripping. That is not the same as nothing being wrong.' }
        : {}),
    };
  },
};
