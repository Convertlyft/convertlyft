/**
 * CVL-388 (owner "name the fix", rage/dead): THE ELEMENT IN CONTEXT. The page photo (the capture job's newest screenshot
 * of that page on that device) cropped around where people's rage bursts or dead clicks on ONE element landed, the place
 * ringed. It is the page as photographed, marked where people clicked — never a frame of a visit. Pure over bytes: the
 * route fetches, this draws.
 */
import { decodePng } from './png';
import { encodeJpeg } from './jpeg';
import { cropBox, ring, scaleToWidth, type Colour } from './raster';

export const CROP_MAX_WIDTH = 640;
export const CROP_MAX_BYTES = 80_000;
const QUALITIES = [72, 62, 52, 42];
/** Ink, not alarm red: the ring says where, the words say what is wrong. */
const RING: Colour = [17, 24, 39];
const HALO: Colour = [255, 255, 255];

/** One click: its page position and the width of the screen it was made on (the tracker's `spot`: px, py, vw). */
export interface CropSpot {
  px: number;
  py: number;
  vw: number;
}

export interface ElementCrop {
  mime_type: 'image/jpeg';
  bytes: Uint8Array;
  width: number;
  height: number;
  /** How many of the clicks fell on the photo and were used. */
  placed: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Crop `png` around the median of `spots`, each scaled by its own screen width onto the photo (Pane 3: a click is
 * placed by the screen it was made on). Null when no click lands on the photo (the page was photographed shorter, or
 * the clicks are below it): nothing to show, and nothing is invented.
 */
export function drawElementCrop(png: Uint8Array, spots: CropSpot[], device: 'desktop' | 'mobile'): ElementCrop | null {
  const page = decodePng(png);
  const pts = spots
    .filter((s) => s.vw > 0 && Number.isFinite(s.px) && Number.isFinite(s.py))
    .map((s) => ({ x: (s.px * page.width) / s.vw, y: (s.py * page.width) / s.vw }))
    .filter((p) => p.x >= 0 && p.x < page.width && p.y >= 0 && p.y < page.height);
  if (pts.length === 0) return null;
  const cx = median(pts.map((p) => p.x));
  const cy = median(pts.map((p) => p.y));
  // A phone shows its whole width; a computer a bit over half of it, so the element keeps its surroundings.
  const cw = device === 'mobile' ? page.width : Math.min(page.width, Math.round(page.width * 0.55));
  const ch = Math.min(page.height, Math.round(cw * (device === 'mobile' ? 1.1 : 0.6)));
  const left = Math.max(0, Math.min(page.width - cw, Math.round(cx - cw / 2)));
  const top = Math.max(0, Math.min(page.height - ch, Math.round(cy - ch / 2)));
  const img = scaleToWidth(cropBox(page, left, top, cw, ch), Math.min(CROP_MAX_WIDTH, cw));
  const s = img.width / cw;
  const r = Math.max(14, Math.round(26 * Math.max(s, 0.5)));
  ring(img, (cx - left) * s, (cy - top) * s, r + 2, 3, HALO);
  ring(img, (cx - left) * s, (cy - top) * s, r, 3, RING);
  for (const quality of QUALITIES) {
    const bytes = encodeJpeg(img, quality);
    if (bytes.length <= CROP_MAX_BYTES || quality === QUALITIES[QUALITIES.length - 1]) {
      return { mime_type: 'image/jpeg', bytes, width: img.width, height: img.height, placed: pts.length };
    }
  }
  return null;
}
