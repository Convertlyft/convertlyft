/**
 * Q51 — cvl_set_recording_paths: which pages the tag masks or skips. The same
 * write the Settings section makes (packages/db/src/recording-paths-store.ts):
 * a preview unless confirm: true, then the two keys in `tracker_config` and a
 * purge of the tag's CDN copy.
 *
 * THE SEAT, AS IN SETTINGS. The door has already checked `seo:write`, which a
 * seat exercises under the `experiments` right — the right the Settings
 * section requires. The in-process Ask seat has no token and does not save:
 * it may preview, and the owner saves from Settings.
 */
import { setRecordingPaths } from '../../../../packages/db/src/recording-paths-store';
import { spec, ToolFailure, type McpTool } from '../registry';
import { seatRefusal } from './seo-research';

export const setRecordingPathsTool: McpTool = {
  ...spec('cvl_set_recording_paths'),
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
    const out = await setRecordingPaths(ctx.db, ctx.workspaceId, {
      mask_paths: args?.mask_paths,
      skip_paths: args?.skip_paths,
      confirm,
    });
    if (out.status !== 200) {
      throw new ToolFailure(out.body.message, { code: out.body.error, field: out.body.field, http_status: 400 });
    }
    // The match counts are read from stored records: the rollups and the crawl.
    return { evidence: 'indexed', ...out.body };
  },
};
