import { describe, expect, it } from 'vitest';
import { CROP_MAX_BYTES, CROP_MAX_WIDTH, drawElementCrop } from '../lib/render/element-crop';
import { cropBox } from '../lib/render/raster';
import { pagePng } from './heatmap-seed';

/**
 * CVL-388 (owner "name the fix", rage/dead): the element in context — the page photo cropped around where the element's
 * clicks landed, ringed. Each click is placed by the screen it was made on (Pane 3), and a click off the photo shows
 * nothing rather than a guess.
 */
describe('drawElementCrop', () => {
  it('a computer page: a JPEG at most 640 wide and 80 KB, around the clicks', () => {
    const out = drawElementCrop(new Uint8Array(pagePng(1440, 3000)), [
      { px: 700, py: 1200, vw: 1440 }, { px: 710, py: 1210, vw: 1440 }, { px: 2000, py: 9000, vw: 1440 },
    ], 'desktop');
    expect(out).not.toBeNull();
    expect(out!.mime_type).toBe('image/jpeg');
    expect(out!.width).toBeLessThanOrEqual(CROP_MAX_WIDTH);
    expect(out!.bytes.length).toBeLessThanOrEqual(CROP_MAX_BYTES);
    expect([out!.bytes[0], out!.bytes[1]]).toEqual([0xff, 0xd8]);
    expect(out!.placed).toBe(2); // the click off the photo is left out
  });

  it('a click is scaled by its own screen: a 360-wide phone click lands on a 1080-px phone photo at 3×', () => {
    const out = drawElementCrop(new Uint8Array(pagePng(1080, 4000)), [{ px: 180, py: 600, vw: 360 }], 'mobile');
    expect(out).not.toBeNull();
    expect(out!.placed).toBe(1);
    // 600 px down a 360-wide screen is 1,800 px down a 1080-px photo: past a 1,500-px photo, so nothing is drawn.
    expect(drawElementCrop(new Uint8Array(pagePng(1080, 1500)), [{ px: 180, py: 600, vw: 360 }], 'mobile')).toBeNull();
  });

  it('no click on the photo, nothing drawn', () => {
    expect(drawElementCrop(new Uint8Array(pagePng(1280, 800)), [{ px: 100, py: 5000, vw: 1280 }], 'desktop')).toBeNull();
    expect(drawElementCrop(new Uint8Array(pagePng(1280, 800)), [], 'desktop')).toBeNull();
  });
});

describe('cropBox', () => {
  it('takes the rectangle, clamped to the image', () => {
    const img = { width: 4, height: 3, data: Uint8Array.from({ length: 36 }, (_, i) => i) };
    const c = cropBox(img, 1, 1, 2, 5);
    expect([c.width, c.height]).toEqual([2, 2]);
    expect([...c.data.slice(0, 3)]).toEqual([15, 16, 17]); // pixel (1, 1)
  });
});
