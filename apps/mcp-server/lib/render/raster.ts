/**
 * SERVER-SIDE RASTER, PART 2: crop, scale and draw on RGB pixels (Agent
 * Surface S7). Shared on purpose: the heatmap image uses it now, and the
 * replay frames of S8 (`cvl_replay_moment`) can draw with the same calls.
 *
 * Only what a picture for an AI needs: an area-average downscale (no
 * upscaling — it would only blur), a vertical crop, soft spots laid over the
 * page, and numbered markers. Digits are a 5x7 bitmap, drawn scaled.
 */
import type { Rgb } from './png';

export type Colour = readonly [number, number, number];

/** Rows `top` to `top + height` of an image (clamped to it). */
export function cropRows(img: Rgb, top: number, height: number): Rgb {
  const t = Math.max(0, Math.min(img.height - 1, Math.floor(top)));
  const h = Math.max(1, Math.min(img.height - t, Math.floor(height)));
  return { width: img.width, height: h, data: img.data.slice(t * img.width * 3, (t + h) * img.width * 3) };
}

/** The image at `width` px wide (never wider than it is), each output pixel the mean of the source pixels it covers. */
export function scaleToWidth(img: Rgb, width: number): Rgb {
  if (width >= img.width) return img;
  const s = img.width / width;
  const height = Math.max(1, Math.round(img.height / s));
  const out = new Uint8Array(width * height * 3);
  for (let oy = 0; oy < height; oy++) {
    const y0 = Math.floor(oy * s);
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((oy + 1) * s)));
    for (let ox = 0; ox < width; ox++) {
      const x0 = Math.floor(ox * s);
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((ox + 1) * s)));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++) {
        let p = (y * img.width + x0) * 3;
        for (let x = x0; x < x1; x++, p += 3) {
          r += img.data[p]!;
          g += img.data[p + 1]!;
          b += img.data[p + 2]!;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (oy * width + ox) * 3;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
    }
  }
  return { width, height, data: out };
}

function blend(img: Rgb, x: number, y: number, c: Colour, a: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || a <= 0) return;
  const p = (y * img.width + x) * 3;
  img.data[p] = img.data[p]! + (c[0] - img.data[p]!) * a;
  img.data[p + 1] = img.data[p + 1]! + (c[1] - img.data[p + 1]!) * a;
  img.data[p + 2] = img.data[p + 2]! + (c[2] - img.data[p + 2]!) * a;
}

/** A soft spot: `alpha` at the centre, fading to nothing at `radius`. */
export function spot(img: Rgb, cx: number, cy: number, radius: number, c: Colour, alpha: number): void {
  const r = Math.max(1, radius);
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d < 1) blend(img, x, y, c, alpha * (1 - d * d));
    }
  }
}

/** A solid disc with a hard (one-pixel anti-aliased) edge. */
export function disc(img: Rgb, cx: number, cy: number, radius: number, c: Colour): void {
  for (let y = Math.floor(cy - radius - 1); y <= Math.ceil(cy + radius + 1); y++) {
    for (let x = Math.floor(cx - radius - 1); x <= Math.ceil(cx + radius + 1); x++) {
      const edge = radius - Math.hypot(x - cx, y - cy);
      blend(img, x, y, c, Math.max(0, Math.min(1, edge + 0.5)));
    }
  }
}

/** 5x7 digits, one row per string, '#' = ink. */
const DIGITS: Record<string, readonly string[]> = {
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
};

/** Digits centred on (cx, cy), each bitmap pixel drawn `scale` px square. */
export function digits(img: Rgb, text: string, cx: number, cy: number, scale: number, c: Colour): void {
  const chars = [...text].filter((ch) => ch in DIGITS);
  const w = chars.length * 6 * scale - scale;
  let left = Math.round(cx - w / 2);
  const top = Math.round(cy - (7 * scale) / 2);
  for (const ch of chars) {
    DIGITS[ch]!.forEach((row, ry) => {
      [...row].forEach((cell, rx) => {
        if (cell !== '#') return;
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) blend(img, left + rx * scale + dx, top + ry * scale + dy, c, 1);
      });
    });
    left += 6 * scale;
  }
}

/** A numbered marker: a ringed disc with the number in it, sized for an image `width` px wide. */
export function marker(img: Rgb, cx: number, cy: number, n: number, fill: Colour, ink: Colour = [255, 255, 255]): void {
  const scale = img.width >= 700 ? 3 : 2;
  const radius = 8 * scale;
  disc(img, cx, cy, radius + scale, ink);
  disc(img, cx, cy, radius, fill);
  digits(img, String(n), cx, cy, scale, ink);
}

/** The rectangle `left, top, w, h` of an image (clamped to it). CVL-388: the rage/dead element crop. */
export function cropBox(img: Rgb, left: number, top: number, w: number, h: number): Rgb {
  const l = Math.max(0, Math.min(img.width - 1, Math.floor(left)));
  const t = Math.max(0, Math.min(img.height - 1, Math.floor(top)));
  const cw = Math.max(1, Math.min(img.width - l, Math.floor(w)));
  const ch = Math.max(1, Math.min(img.height - t, Math.floor(h)));
  const data = new Uint8Array(cw * ch * 3);
  for (let y = 0; y < ch; y++) data.set(img.data.subarray(((t + y) * img.width + l) * 3, ((t + y) * img.width + l + cw) * 3), y * cw * 3);
  return { width: cw, height: ch, data };
}

/** A ring `thickness` px wide at `radius`: marks a place without covering what is there. */
export function ring(img: Rgb, cx: number, cy: number, radius: number, thickness: number, c: Colour): void {
  const outer = radius + thickness;
  for (let y = Math.floor(cy - outer - 1); y <= Math.ceil(cy + outer + 1); y++) {
    for (let x = Math.floor(cx - outer - 1); x <= Math.ceil(cx + outer + 1); x++) {
      const edge = Math.abs(Math.hypot(x - cx, y - cy) - radius - thickness / 2) - thickness / 2;
      if (edge < 1) blend(img, x, y, c, Math.min(1, 1 - edge));
    }
  }
}
