/**
 * Owner 2026-10-20 — cvl_set_capture: "Record every visit", or only the ones that matter. The same write the Settings
 * row makes (packages/db/src/capture-store.ts): a preview unless confirm: true, then `tracker_config.capture` and a
 * purge of the tag's CDN copy. The seat rule is cvl_set_recording_paths' (recording-paths.ts): the `experiments` right.
 */
import { setCapture } from '../../../../packages/db/src/capture-store';
import { spec, ToolFailure, type McpTool } from '../registry';
import { seatRefusal } from './seo-research';

export const setCaptureTool: McpTool = {
  ...spec('cvl_set_capture'),
  async run(ctx, args) {
    const confirm = args?.confirm === true;
    if (confirm) {
      const refused = await seatRefusal(ctx, 'experiments');
      if (refused) {
        throw new ToolFailure(`Nothing was saved: ${refused} on the seat that made this connection.`, {
          code: 'missing_right',
          required_right: 'experiments',
          http_status: 403,
        });
      }
    }
    const out = await setCapture(ctx.db, ctx.workspaceId, { capture: args?.capture, confirm });
    if (out.status !== 200) throw new ToolFailure(out.body.message, { code: out.body.error, field: out.body.field, http_status: 400 });
    return { evidence: 'indexed', ...out.body };
  },
};
