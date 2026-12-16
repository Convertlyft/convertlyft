/**
 * THE HEATMAP PICTURE (Agent Surface S7, D10 layer 2): the page's newest
 * screenshot, the clicks on each element drawn as a spot where that element
 * sits, and the top 5 numbered 1–5 to match the JSON beside it.
 *
 * Sized for an AI to read: about 1000 px wide (never wider than the photo was
 * taken — a 390-px phone photo stays 390 px) and under 300 KB. A long page is
 * cropped to the band that holds the most numbered elements, and the result
 * says which band it shows. Pure functions over bytes: no database, no
 * network — the tool fetches, this draws.
 */
import { decodePng } from './png';
import { encodeJpeg } from './jpeg';
import { cropRows, marker, scaleToWidth, spot, type Colour } from './raster';

export const IMAGE_MAX_WIDTH = 1000;
export const IMAGE_MAX_BYTES = 300_000;
/** The tallest picture drawn, in output pixels, before the size loop narrows it. */
const START_MAX_HEIGHT = 2000;
const QUALITIES = [70, 60, 50, 40];

/** The brand blue (theme `primary`): heat here is attention, not breakage, so never red. */
const HEAT: Colour = [2, 122, 242];
const MARK: Colour = [17, 24, 39];

export interface PlacedElement {
  /** 1-based rank in the JSON's `top_elements`. */
  rank: number;
  clicks: number;
  /** Where the element sits on the photo: x as % of its width, y in photo pixels. Null when unknown. */
  x_pct: number | null;
  y_px: number | null;
}

export interface HeatmapPicture {
  mime_type: 'image/jpeg';
  bytes: Uint8Array;
  width: number;
  height: number;
  quality: number;
  /** The band of the page the picture shows, in photo pixels from the top. */
  shows: { from_px: number; to_px: number; page_height_px: number };
  /** The ranks numbered on the picture. */
  numbered: number[];
}

/** The window of `span` rows that holds the most of the top 5 (ties: the higher-ranked, then the higher on the page). */
function band(placed: PlacedElement[], pageH: number, span: number): number {
  if (pageH <= span) return 0;
  const top5 = placed.filter((p) => p.rank <= 5 && p.y_px !== null);
  const margin = Math.round(span * 0.08);
  const starts = [0, ...top5.map((p) => Math.max(0, Math.min(pageH - span, p.y_px! - margin)))];
  let best = 0;
  let bestScore = -1;
  for (const s of starts) {
    const inside = top5.filter((p) => p.y_px! >= s && p.y_px! < s + span);
    const score = inside.reduce((n, p) => n + 100 - p.rank, 0);
    if (score > bestScore) {
      best = s;
      bestScore = score;
    }
  }
  return best;
}

/** Draw the picture. Throws `UnsupportedImage` (png.ts) on a screenshot it cannot read. */
export function drawHeatmap(png: Uint8Array, placed: PlacedElement[]): HeatmapPicture {
  const page = decodePng(png);
  const width = Math.min(IMAGE_MAX_WIDTH, page.width);
  const scale = width / page.width;
  const maxClicks = Math.max(1, ...placed.map((p) => p.clicks));
  let maxHeight = START_MAX_HEIGHT;
  for (;;) {
    const span = Math.min(page.height, Math.round(maxHeight / scale));
    const top = band(placed, page.height, span);
    const img = scaleToWidth(cropRows(page, top, span), width);
    const visible = placed.filter((p) => p.x_pct !== null && p.y_px !== null && p.y_px >= top && p.y_px < top + span);
    const at = (p: PlacedElement) => [(p.x_pct! / 100) * img.width, (p.y_px! - top) * scale] as const;
    // Spots first, faint and wide for the busy elements, then the numbers on top.
    for (const p of [...visible].sort((a, b) => a.clicks - b.clicks)) {
      const [x, y] = at(p);
      const share = Math.sqrt(p.clicks / maxClicks);
      spot(img, x, y, (18 + 52 * share) * Math.max(scale, 0.6), HEAT, 0.3 + 0.35 * share);
    }
    const numbered = visible.filter((p) => p.rank <= 5).sort((a, b) => b.rank - a.rank);
    for (const p of numbered) marker(img, at(p)[0], at(p)[1], p.rank, MARK);
    for (const quality of QUALITIES) {
      const bytes = encodeJpeg(img, quality);
      if (bytes.length <= IMAGE_MAX_BYTES) {
        return {
          mime_type: 'image/jpeg',
          bytes,
          width: img.width,
          height: img.height,
          quality,
          shows: { from_px: top, to_px: top + span, page_height_px: page.height },
          numbered: numbered.map((p) => p.rank).sort((a, b) => a - b),
        };
      }
    }
    maxHeight = Math.round(maxHeight * 0.75);
  }
}
