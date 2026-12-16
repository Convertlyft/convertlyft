/**
 * `cvl_explore` — the answer to a question nobody wrote a reader for.
 *
 * SECOND-CLASS ON PURPOSE, and the shape says so before the copy does. It is
 * registered through `ask-local.ts` like the verbs, it holds no scope, and
 * everything it returns carries `evidence: 'exploratory'` — the fourth class,
 * which exists so a figure from here can be SHOWN and can never travel.
 *
 * WHAT IT MAY NEVER DO, from §5.3: enter a digest, back a proposal, start or
 * stop an experiment, or be recorded as a finding. The first three are
 * structural — nothing in those paths reads a citation from a turn — and the
 * fourth is already enforced in `runAskTools`, which refuses `cvl_remember`
 * with kind `finding` from this seat because a finding must cite a receipt and
 * Ask has no receipt chain.
 *
 * THE MODEL WRITES NO SQL. `compileExplore` takes a structured request and
 * emits the statement from our own constants; see `packages/db/src/explore-query.ts`
 * for why that is the whole design rather than a precaution.
 */
import { compileExplore, exploreMenu, ExploreRefusal, EXPLORE_MAX_ROWS } from '../../../packages/db/src/explore-query.ts';
import { ToolFailure, type McpTool, type ToolContext } from '../../mcp-server/lib/registry.ts';
import { listExperiments } from '../../../packages/db/src/experiments-store.ts';
import { readArmCounts, readExperiment } from '../../../packages/db/src/experiment-results.ts';
import { resolveOne } from './ask-resolve.ts';
import { elementsOnPath } from '../../../packages/db/src/element-inventory.ts';

export function exploreTool(): McpTool {
  return {
    name: 'cvl_explore',
    title: 'Explore the daily rollups',
    description:
      'Answer a counting question no other reading covers, over the daily rollups. Group by a dimension, sum a measure, filter by day. ' +
      'The result is EXPLORATORY: show it and say so, and never treat it as a checked reading — do not base a recommendation, a report or an experiment on it. ' +
      'Daily grain only; it cannot answer anything about a single visit or the order of events in a visit. ' +
      exploreMenu(),
    inputSchema: {
      type: 'object',
      properties: {
        relation: { type: 'string', description: 'Which rollup to read.' },
        measures: { type: 'array', items: { type: 'string' }, description: 'What to sum. At least one.' },
        group_by: { type: 'array', items: { type: 'string' }, description: 'Dimensions to group by.' },
        since: { type: 'string', description: 'First day, YYYY-MM-DD.' },
        until: { type: 'string', description: 'Last day, YYYY-MM-DD.' },
        limit: { type: 'number', description: `Rows to return, up to ${EXPLORE_MAX_ROWS}.` },
      },
      required: ['relation', 'measures'],
    },
    class: 'read',
    surfaces: [],
    scopes: [],
    async run(ctx: ToolContext, args: Record<string, unknown>) {
      let plan;
      try {
        plan = compileExplore(
          {
            relation: String(args.relation ?? ''),
            measures: Array.isArray(args.measures) ? (args.measures as string[]).map(String) : [],
            groupBy: Array.isArray(args.group_by) ? (args.group_by as string[]).map(String) : [],
            since: typeof args.since === 'string' ? args.since : null,
            until: typeof args.until === 'string' ? args.until : null,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          ctx.workspaceId,
        );
      } catch (error) {
        // A REFUSAL THE MODEL CAN ACT ON, not a fault it cannot: the sentence
        // names the relation or the column that does not exist and lists what
        // does, so the next attempt is a better question rather than a retry.
        if (error instanceof ExploreRefusal) throw new ToolFailure(error.message, { code: 'bad_explore' });
        throw error;
      }
      const rows = await ctx.db.query<Record<string, unknown>>(plan.sql, [...plan.params]);
      return {
        evidence: 'exploratory' as const,
        rows_returned: rows.length,
        rows,
        // Said in the same breath, every time, per the voice law. The reader
        // is being handed a number whose DEFINITION was chosen by a model.
        limit:
          'This was explored on request rather than read by a checked reading: the question was assembled ' +
          'for this answer and nobody has verified that it counts what you mean. Treat it as a lead, not a ' +
          'result — it must not be the basis of a report, a change or a test.',
      };
    },
  };
}

/**
 * `cvl_experiment_results` — what an experiment showed, or why it cannot say.
 *
 * THE REFUSAL TRAVELS WITH THE NUMBERS. `readExperiment` decides whether one
 * arm is genuinely ahead, and its sentence rides on the payload as
 * `verdict_line` so the narration quotes OUR words rather than composing its
 * own reading of two rates. A model looking at 10% against 10.8% will call that
 * a win every time; the whole point of §6.7 is that it is not one.
 *
 * Addressed BY NAME (`ask-resolve.ts`), so no experiment id ever reaches the
 * model's context.
 */
export function experimentResultsTool(): McpTool {
  return {
    name: 'cvl_experiment_results',
    title: 'What an experiment showed',
    description:
      'Read one swap experiment by name: how many people were in each arm, how many did the goal, and whether any arm is genuinely ahead. ' +
      'QUOTE verdict_line as the result — do not read a winner out of the rates yourself. A difference that has not cleared the bar is not a result, and saying otherwise is the failure this reading exists to prevent.',
    inputSchema: {
      type: 'object',
      properties: { experiment: { type: 'string', description: 'The experiment, as the person names it.' } },
      required: ['experiment'],
    },
    class: 'read',
    surfaces: [],
    scopes: [],
    async run(ctx: ToolContext, args: Record<string, unknown>) {
      const all = await listExperiments(ctx.db, ctx.workspaceId);
      const experiment = resolveOne(all, String(args.experiment ?? ''), 'experiment');
      const row = all.find((e) => e.id === experiment.id)!;
      if (!row.goal_event_key) {
        throw new ToolFailure(
          `“${row.name}” has no goal set, so there is nothing to measure it against. Set the goal before reading it.`,
          { code: 'no_goal' },
        );
      }
      const arms = await readArmCounts(ctx.db, ctx.workspaceId, row.id, row.goal_event_key, row.goal_path);
      // S35: judged against its own split; a pre-registered test is never read here.
      const reading = readExperiment(arms, { split: row.arms_split, fixedHorizon: row.plan_doc != null });
      return {
        evidence: 'measured' as const,
        experiment: row.name,
        status: row.status,
        goal: row.goal_event_key,
        arms: reading.arms,
        // OUR SENTENCE, NOT THE MODEL'S. See the note above.
        verdict_line: reading.verdictLine,
        decided: reading.decided,
        ...(row.underpowered
          ? {
              limit:
                'This experiment was started past the power check, so it is marked underpowered for life: ' +
                'the counts are real and no result should be read from them.',
            }
          : {}),
      };
    },
  };
}

/**
 * `cvl_page_elements` — the elements a page actually has, so a swap points at
 * something real.
 *
 * THIS EXISTS BECAUSE `cvl_draft_swap` SHIPPED FIRST. Without it the model has
 * to invent a CSS selector against a page it has never seen, and a swap aimed
 * at nothing lands silently in `missed`. The spine tells it to read this before
 * drafting; the inventory is what makes that instruction followable.
 */
export function pageElementsTool(): McpTool {
  return {
    name: 'cvl_page_elements',
    title: 'What is on a page',
    description:
      'The text elements a page actually has, taken from recordings of real visits — each with a selector a swap can use and a sample of its words. ' +
      'READ THIS BEFORE DRAFTING A SWAP and use a selector it returns. Never invent one: a swap aimed at an element that does not exist is saved, served and silently changes nothing. ' +
      'Masked and no-capture regions are absent by design and must not be swapped.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The page path, e.g. / or /pricing.' },
      },
      required: ['path'],
    },
    class: 'read',
    surfaces: [],
    scopes: [],
    async run(ctx: ToolContext, args: Record<string, unknown>) {
      const path = String(args.path ?? '').trim();
      const elements = await elementsOnPath(ctx.db, ctx.workspaceId, path);
      return {
        evidence: 'measured' as const,
        path,
        elements_found: elements.length,
        elements,
        ...(elements.length === 0
          ? {
              limit:
                'No recording of this page carries an element we can offer. That usually means visit ' +
                'recording is off, no visit to this path has been recorded yet, or the page is inside a ' +
                'region the site asked us not to capture. Do not guess a selector from the page name — a ' +
                'swap aimed at nothing is saved, served and changes nothing.',
            }
          : {}),
      };
    },
  };
}
