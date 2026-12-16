/**
 * CVL-388 (owner "name the fix", rage/dead; Pane 3's to-do "Evidence"): the element in context for ONE rage or
 * dead-click to-do — GET /connect/todos/crop?ws=&id= (todo-routes.ts). The page's newest photo on the device the
 * element's clicks were made on, cropped around them and ringed (apps/mcp-server/lib/render/element-crop.ts).
 * Nothing qualifies → null (204): another kind of to-do, no click carrying a page position, no photo of that page, a
 * photo too old to trust, or no click on the photo. Never a crop of another element, never a filler image.
 */
import type { PgDriver } from './connections-store.ts';
import { todoDetail } from '../../../packages/db/src/todos-read.ts';
import { CROP_DAYS, cropSource, cropTargetOf, type CropKind } from '../../../packages/db/src/element-crop.ts';
import { latestScreenshot } from '../../../packages/db/src/heatmap-agent.ts';
import { drawElementCrop } from '../../mcp-server/lib/render/element-crop.ts';

/** A photo taken this long before the clicks' week began is too old to place them on: the page may have changed. */
export const CROP_PHOTO_MAX_AGE_DAYS = 30;

export interface TodoCrop {
  image: string;
  width: number;
  height: number;
  path: string;
  device: 'desktop' | 'mobile';
  kind: CropKind;
  /** The element, picked once (behavior.ts targetKey), and its words (targetLabel): the ones the Do line names. */
  element_key: string;
  label: string | null;
  photo_at: string;
  /** The photo was taken before these clicks: the page may have moved since (Pane 3 says so under the picture). */
  photo_before_clicks: boolean;
  /** How many of the element's clicks were placed on the photo. */
  clicks: number;
}

export interface CropDeps {
  photo: (storagePath: string) => Promise<Uint8Array | string>;
  now?: () => Date;
}

/** undefined: no such to-do (404). null: nothing qualifies (204). */
export async function todoCrop(db: PgDriver, ws: string, id: string, deps: CropDeps): Promise<TodoCrop | null | undefined> {
  const todo = await todoDetail(db as never, ws, id);
  if (!todo) return undefined;
  const target = cropTargetOf(todo as never);
  if (!target) return null;
  const now = deps.now?.() ?? new Date();
  const source = await cropSource(db as never, ws, target, now);
  if (!source) return null;
  const shot = await latestScreenshot(db as never, ws, target.path, source.device);
  if (!shot || shot.status !== 'captured' || !shot.storage_path || !shot.captured_at) return null;
  const weekStart = now.getTime() - CROP_DAYS * 86_400_000;
  if (Date.parse(shot.captured_at) < weekStart - CROP_PHOTO_MAX_AGE_DAYS * 86_400_000) return null;
  const bytes = await deps.photo(shot.storage_path);
  if (typeof bytes === 'string') return null;
  let crop;
  try {
    crop = drawElementCrop(bytes, source.spots, source.device);
  } catch {
    return null; // a photo this reader cannot decode (png.ts UnsupportedImage): no picture, said by its absence
  }
  if (!crop) return null;
  return {
    image: `data:image/jpeg;base64,${Buffer.from(crop.bytes).toString('base64')}`,
    width: crop.width,
    height: crop.height,
    path: target.path,
    device: source.device,
    kind: target.kind,
    element_key: source.element_key,
    label: source.label,
    photo_at: shot.captured_at,
    photo_before_clicks: Date.parse(shot.captured_at) < Date.parse(source.first_at),
    clicks: crop.placed,
  };
}
