// Added by Convertlyft (E4, SPEED-SCALE-BUILD): a gzip body built synchronously, for the flush that
// runs as the page is hidden or left. CompressionStream is async and the page can be gone before it
// finishes, losing the visit's last seconds; stored (uncompressed) deflate blocks inside a valid gzip
// container are ready at once, and the server gunzips them like any other upload.
let table: Uint32Array | null = null;

function crc32(bytes: Uint8Array): number {
    if (!table) {
        table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

export function storedGzip(text: string): Uint8Array {
    const data = new TextEncoder().encode(text);
    const blocks = Math.max(1, Math.ceil(data.length / 0xffff));
    const out = new Uint8Array(10 + data.length + blocks * 5 + 8);
    out.set([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 0xff], 0);
    let at = 10;
    for (let b = 0; b < blocks; b++) {
        const start = b * 0xffff;
        const len = Math.min(0xffff, data.length - start);
        out[at++] = b === blocks - 1 ? 1 : 0;
        out[at++] = len & 0xff;
        out[at++] = (len >>> 8) & 0xff;
        out[at++] = ~len & 0xff;
        out[at++] = (~len >>> 8) & 0xff;
        out.set(data.subarray(start, start + len), at);
        at += len;
    }
    const crc = crc32(data);
    const size = data.length >>> 0;
    for (const v of [crc, size]) {
        out[at++] = v & 0xff;
        out[at++] = (v >>> 8) & 0xff;
        out[at++] = (v >>> 16) & 0xff;
        out[at++] = (v >>> 24) & 0xff;
    }
    return out;
}
