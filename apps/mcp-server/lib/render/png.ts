/**
 * SERVER-SIDE RASTER, PART 1: read a PNG into RGB pixels (Agent Surface S7).
 *
 * WHY NOT A LIBRARY. No image package is a dependency of this repo (no sharp,
 * no canvas, no pngjs), and S7 adds none. The screenshots this reads are the
 * capture job's own output (`scripts/heatmap-capture.ts`, Chromium
 * `page.screenshot({ type: 'png' })`): 8-bit, non-interlaced, truecolour with
 * or without alpha. That is a small, fixed subset of PNG, and `node:zlib` does
 * the hard part. Anything outside the subset is refused by name rather than
 * drawn wrong.
 */
import { inflateSync } from 'node:zlib';

/** Opaque RGB pixels, row-major, 3 bytes each. */
export interface Rgb {
  width: number;
  height: number;
  data: Uint8Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** Channels per pixel for the colour types this reader takes. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export class UnsupportedImage extends Error {}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** A PNG's pixels as opaque RGB. Alpha is laid over white, as a page background is. */
export function decodePng(bytes: Uint8Array): Rgb {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || SIGNATURE.some((b, i) => buf[i] !== b)) throw new UnsupportedImage('not a PNG');
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8]!;
      const colour = body[9]!;
      if (depth !== 8 || body[12] !== 0 || !(colour in CHANNELS)) {
        throw new UnsupportedImage(`PNG depth ${depth}, colour type ${colour}, interlace ${body[12]} is not read here`);
      }
      channels = CHANNELS[colour]!;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!width || !height || idat.length === 0) throw new UnsupportedImage('PNG has no image data');

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new UnsupportedImage('PNG data is short');
  const out = new Uint8Array(width * height * 3);
  let prev = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base]!;
    for (let x = 0; x < stride; x++) {
      const v = raw[base + 1 + x]!;
      const left = x >= channels ? row[x - channels]! : 0;
      const up = prev[x]!;
      const ul = x >= channels ? prev[x - channels]! : 0;
      row[x] =
        filter === 0 ? v
        : filter === 1 ? v + left
        : filter === 2 ? v + up
        : filter === 3 ? v + ((left + up) >> 1)
        : v + paeth(left, up, ul);
    }
    const o = y * width * 3;
    for (let x = 0; x < width; x++) {
      const p = x * channels;
      const grey = channels <= 2;
      let r = row[p]!;
      let g = grey ? r : row[p + 1]!;
      let b = grey ? r : row[p + 2]!;
      const alpha = channels === 4 ? row[p + 3]! : channels === 2 ? row[p + 1]! : 255;
      if (alpha < 255) {
        r = (r * alpha + 255 * (255 - alpha)) / 255;
        g = (g * alpha + 255 * (255 - alpha)) / 255;
        b = (b * alpha + 255 * (255 - alpha)) / 255;
      }
      out[o + x * 3] = r;
      out[o + x * 3 + 1] = g;
      out[o + x * 3 + 2] = b;
    }
    [prev, row] = [row, prev];
  }
  return { width, height, data: out };
}
