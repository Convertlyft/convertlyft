/**
 * SERVER-SIDE RASTER, PART 3: write RGB pixels as a baseline JPEG (Agent
 * Surface S7).
 *
 * WHY JPEG, AND WHY HERE. A full-page screenshot with a heat layer is a
 * photograph as far as compression goes, and the picture must stay under
 * 300 KB at about 1000 px wide (D10). PNG through `node:zlib` cannot promise
 * that for a long page; JPEG at a moderate quality can. No encoder is a
 * dependency of this repo and S7 adds none, so this is the textbook baseline
 * encoder (ITU T.81): JFIF, 4:2:0 chroma, the Annex K quantisation and
 * Huffman tables scaled by the usual IJG quality rule. Every MCP client that
 * shows images reads it.
 */
import type { Rgb } from './png';

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array<number>(32).fill(99),
];

// Annex K.3 Huffman tables: code counts for lengths 1..16, then the symbols.
const DC_LUMA = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_CHROMA = { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const AC_LUMA = {
  bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  vals: hex(
    '01020300041105122131410613516107227114328191a1082342b1c11552d1f0' +
      '2433627282090a161718191a25262728292a3435363738393a43444546474849' +
      '4a535455565758595a636465666768696a737475767778797a838485868788' +
      '898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3' +
      'c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5' +
      'f6f7f8f9fa',
  ),
};
const AC_CHROMA = {
  bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  vals: hex(
    '000102031104052131061241510761711322328108144291a1b1c109233352f0' +
      '156272d10a162434e125f11718191a262728292a35363738393a434445464748' +
      '494a535455565758595a636465666768696a737475767778797a828384858687' +
      '88898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3' +
      'c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8' +
      'f9fa',
  ),
};

function hex(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16));
  return out;
}

type Code = { code: number; len: number };
function codes(table: { bits: number[]; vals: number[] }): Code[] {
  const out: Code[] = [];
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < table.bits[len - 1]!; i++) out[table.vals[k++]!] = { code: code++, len };
    code <<= 1;
  }
  return out;
}

const HUFF = { dcY: codes(DC_LUMA), acY: codes(AC_LUMA), dcC: codes(DC_CHROMA), acC: codes(AC_CHROMA) };

/** cos table for the separable 8x8 DCT: M[u][x] = C(u)/2 * cos((2x+1)uπ/16). */
const M: number[] = [];
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) M.push(((u === 0 ? Math.SQRT1_2 : 1) / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16));

function scaled(base: number[], quality: number): number[] {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const s = q < 50 ? 5000 / q : 200 - 2 * q;
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
}

class Bits {
  buf = new Uint8Array(1 << 16);
  n = 0;
  private acc = 0;
  private count = 0;
  byte(b: number): void {
    if (this.n === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.n++] = b;
  }
  bytes(list: number[]): void {
    for (const b of list) this.byte(b);
  }
  put(code: number, len: number): void {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1);
      if (++this.count === 8) {
        this.byte(this.acc);
        if (this.acc === 0xff) this.byte(0); // byte stuffing
        this.acc = 0;
        this.count = 0;
      }
    }
  }
  flush(): void {
    if (this.count > 0) this.put((1 << (8 - this.count)) - 1, 8 - this.count);
  }
}

const block = new Float64Array(64);
const tmp = new Float64Array(64);

/** Forward DCT, quantise, and entropy-code one 8x8 block. Returns its DC value. */
function codeBlock(out: Bits, q: number[], prevDc: number, dc: Code[], ac: Code[]): number {
  for (let u = 0; u < 8; u++) {
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += M[u * 8 + y]! * block[y * 8 + x]!;
      tmp[u * 8 + x] = s;
    }
  }
  const coef = new Int32Array(64);
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += tmp[u * 8 + x]! * M[v * 8 + x]!;
      coef[u * 8 + v] = Math.round(s / q[u * 8 + v]!);
    }
  }
  const write = (value: number, table: Code[], symbolBase: number) => {
    const mag = Math.abs(value);
    const cat = mag === 0 ? 0 : 32 - Math.clz32(mag);
    const h = table[symbolBase | cat]!;
    out.put(h.code, h.len);
    if (cat > 0) out.put(value < 0 ? value + (1 << cat) - 1 : value, cat);
  };
  write(coef[0]! - prevDc, dc, 0);
  let run = 0;
  for (let i = 1; i < 64; i++) {
    const v = coef[ZIGZAG[i]!]!;
    if (v === 0) {
      run++;
      continue;
    }
    while (run > 15) {
      out.put(ac[0xf0]!.code, ac[0xf0]!.len);
      run -= 16;
    }
    write(v, ac, run << 4);
    run = 0;
  }
  if (run > 0) out.put(ac[0]!.code, ac[0]!.len);
  return coef[0]!;
}

function dht(out: Bits, id: number, table: { bits: number[]; vals: number[] }): void {
  out.byte(id);
  out.bytes(table.bits);
  out.bytes(table.vals);
}

/** The image as a baseline 4:2:0 JPEG. `quality` is the IJG 1–100 scale. */
export function encodeJpeg(img: Rgb, quality = 70): Uint8Array {
  const { width: w, height: h, data } = img;
  const qY = scaled(LUMA_Q, quality);
  const qC = scaled(CHROMA_Q, quality);
  const out = new Bits();
  out.bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  out.bytes([0xff, 0xdb, 0, 132, 0, ...ZIGZAG.map((z) => qY[z]!), 1, ...ZIGZAG.map((z) => qC[z]!)]);
  out.bytes([0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const tables = [DC_LUMA, AC_LUMA, DC_CHROMA, AC_CHROMA];
  const dhtLen = 2 + tables.reduce((n, t) => n + 17 + t.vals.length, 0);
  out.bytes([0xff, 0xc4, dhtLen >> 8, dhtLen & 255]);
  dht(out, 0x00, DC_LUMA);
  dht(out, 0x10, AC_LUMA);
  dht(out, 0x01, DC_CHROMA);
  dht(out, 0x11, AC_CHROMA);
  out.bytes([0xff, 0xda, 0, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  // Per-pixel Y, Cb, Cr for one 16x16 MCU, edges clamped to the image.
  const Y = new Float64Array(256);
  const Cb = new Float64Array(256);
  const Cr = new Float64Array(256);
  let dcY = 0;
  let dcCb = 0;
  let dcCr = 0;
  for (let my = 0; my < h; my += 16) {
    for (let mx = 0; mx < w; mx += 16) {
      for (let y = 0; y < 16; y++) {
        const sy = Math.min(h - 1, my + y);
        for (let x = 0; x < 16; x++) {
          const p = (sy * w + Math.min(w - 1, mx + x)) * 3;
          const r = data[p]!;
          const g = data[p + 1]!;
          const b = data[p + 2]!;
          Y[y * 16 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          Cb[y * 16 + x] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          Cr[y * 16 + x] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      for (const [bx, by] of [[0, 0], [8, 0], [0, 8], [8, 8]] as const) {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) block[y * 8 + x] = Y[(by + y) * 16 + bx + x]!;
        dcY = codeBlock(out, qY, dcY, HUFF.dcY, HUFF.acY);
      }
      for (const [plane, which] of [[Cb, 0], [Cr, 1]] as const) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const i = y * 32 + x * 2;
            block[y * 8 + x] = (plane[i]! + plane[i + 1]! + plane[i + 16]! + plane[i + 17]!) / 4;
          }
        }
        if (which === 0) dcCb = codeBlock(out, qC, dcCb, HUFF.dcC, HUFF.acC);
        else dcCr = codeBlock(out, qC, dcCr, HUFF.dcC, HUFF.acC);
      }
    }
  }
  out.flush();
  out.bytes([0xff, 0xd9]);
  return out.buf.slice(0, out.n);
}
