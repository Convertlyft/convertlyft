import { createStepFunnel, FunnelInputError, getDb, toFunnelSteps, type ApiScope } from '@convertlyft/db';
import { ToolFailure, type McpTool } from './registry';

/**
 * CVL-770 item 5 (S24) S2b: THE PRESS-ONLY DOOR TOOLS (design §14 option B). A tool here runs only for a press token
 * (resolvePrincipal returned `press`, its one call already checked against the card's tool and args, and spent), and
 * is in no catalogue, no tools/list and no public description: any other credential asking for it gets the door's
 * ordinary "no tool named" answer.
 *
 * cvl_create_funnel saves the steps funnel Ask's card showed, exactly as the Funnels page and Ask's own action
 * (connect-server ask-actions.ts) save one: createStepFunnel with source 'suggested', never taken from the caller.
 */
const CREATE_FUNNEL: McpTool = {
  name: 'cvl_create_funnel',
  title: 'Create a funnel (an Ask card the owner pressed)',
  description: 'Saves the steps funnel an Ask card showed, once, for the press token minted for that card.',
  inputSchema: {
    type: 'object',
    // Exactly what a card shows (Orch, #2154 MEDIUM 1): ask-press.ts refuses any other key before the spend.
    properties: {
      name: { type: 'string' },
      steps: {
        type: 'array',
        items: { type: 'object', properties: { event: { type: 'string' }, path: { type: 'string' }, method: { type: 'string' } }, required: ['event'], additionalProperties: false },
      },
    },
    required: ['name', 'steps'],
  },
  // ponytail: funnels:write is a press-only scope (PRESS_ONLY_SCOPES), outside the published ApiScope vocabulary.
  scopes: ['funnels:write' as ApiScope],
  async run(ctx, args) {
    try {
      const db = await getDb();
      const created = await createStepFunnel(db.rawDriver(), ctx.workspaceId, { name: args.name, steps: toFunnelSteps(args.steps), source: 'suggested' });
      return { evidence: 'indexed', funnel: { id: created.id, name: created.name, steps: created.steps.length } };
    } catch (error) {
      if (error instanceof FunnelInputError) throw new ToolFailure(error.message, { code: 'funnel_input', reason: error.code });
      throw error;
    }
  },
};

const PRESS_ONLY: ReadonlyMap<string, McpTool> = new Map([[CREATE_FUNNEL.name, CREATE_FUNNEL]]);

/** The press-only tool by that name, for a press token only; null for every other caller. */
export const pressOnlyTool = (name: string, press: unknown): McpTool | null => (press ? PRESS_ONLY.get(name) ?? null : null);
