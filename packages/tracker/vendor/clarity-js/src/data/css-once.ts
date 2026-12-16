// Modified by Convertlyft (CVL-499 S4 part b): a stylesheet is sent once a visit. /api/replay/rec (part a, #1889)
// answers a stored upload with `css:<hashes>`, the sheets it holds for this site, and takes a sheet NAMED by
// "\u0001cvl-css:<sha256>" at a CSS position in place of its text; an upload naming a sheet it lacks is refused with a
// 409 that lists them. Here: a sheet whose hash the server acked in this tab is named at queue time, at exactly the
// positions packages/db/src/rec-blobs.ts cssValueIndexes reads (pinned by a parity test), and `unmark` puts every
// named sheet's text back: for an upload whose answer the page may never read (the last one, a leaving flush), and
// for the resend after a 409. The server computes the same sha256 over the same string (rec-blobs.ts extractRecBlobs).
// Self-contained (no @src / @clarity-types import), as stored-gzip.ts: the tests import it under the strict tsconfig.
type Token = unknown;

const Marker = "\u0001cvl-css:";
const MarkerJson = "\\u0001cvl-css:"; // the marker as JSON.stringify writes it inside a payload
const MinChars = 512; // rec-blobs.ts REC_BLOB_MIN_CHARS: a shorter sheet is never a blob, so never named
const RefsMax = 50; // rec-blobs.ts REC_BLOB_REFS_MAX: an upload naming more is refused
const AckKey = "cvl_css"; // this tab's sheets the server said it holds (sessionStorage, as the parked bodies)
const AckMax = 300;

let acked: string[] | null = null;
let marks = 0; // sheets named in the upload being gathered
const texts: { [hash: string]: string } = {};
const hashes = new Map<string, string>(); // a sheet's text to its hash, hashed once a page

function list(): string[] {
    if (acked === null) {
        try { acked = JSON.parse(sessionStorage.getItem(AckKey) || "[]"); } catch { acked = []; }
        if (!Array.isArray(acked)) { acked = []; }
    }
    return acked as string[];
}

function save(): void {
    try { sessionStorage.setItem(AckKey, JSON.stringify(acked)); } catch { /* no storage: this page only */ }
}

/** A `css:` answer's hashes (comma-separated): sheets this site's server holds. */
export function ack(hashList: string): void {
    const a = list();
    for (const h of hashList.split(",")) {
        if (/^[0-9a-f]{64}$/.test(h) && a.indexOf(h) < 0) { a.push(h); }
    }
    if (a.length > AckMax) { a.splice(0, a.length - AckMax); }
    save();
}

/** A 409's hashes: the server no longer holds them, so they go out in full from now on. */
export function forget(missing: string[]): void {
    acked = list().filter((h) => missing.indexOf(h) < 0);
    save();
}

/** A new upload is being gathered: its count of named sheets starts again. */
export function rotated(): void { marks = 0; }

/** The event, with every acked sheet at a CSS position named by its hash (a copy when anything changed). */
export function mark(tokens: Token[]): Token[] {
    const a = list();
    if (a.length === 0) { return tokens; }
    let out = tokens;
    for (const i of cssValueIndexes(tokens)) {
        const css = tokens[i];
        if (typeof css !== "string" || css.length < MinChars || marks >= RefsMax) { continue; }
        let h = hashes.get(css);
        if (h === undefined) { h = sha256(css); hashes.set(css, h); }
        if (a.indexOf(h) < 0) { continue; }
        if (out === tokens) { out = tokens.slice(); }
        out[i] = Marker + h;
        texts[h] = css;
        marks++;
    }
    return out;
}

/** Whether a payload names any sheet. */
export function named(payload: string): boolean { return payload.indexOf(MarkerJson) >= 0; }

/** The payload with every named sheet's text back: byte for byte what it would have been unnamed. */
export function unmark(payload: string): string {
    if (!named(payload)) { return payload; }
    for (const h in texts) {
        const m = JSON.stringify(Marker + h);
        if (payload.indexOf(m) >= 0) { payload = payload.split(m).join(JSON.stringify(texts[h])); }
    }
    return payload;
}

/**
 * The positions of one event that hold CSS text: a StyleSheetUpdate's rules, and a STYLE node's text in a Discover /
 * Mutation / Snapshot. A copy of rec-blobs.ts cssValueIndexes/styleValueIndexes (the tag cannot import the server);
 * tests/css-once-cvl499.test.ts runs both over the same events.
 */
export function cssValueIndexes(event: Token[]): number[] {
    const type = event[1];
    if (type === 46) { return [4]; }
    if (type !== 5 && type !== 6 && type !== 43) { return []; }
    const out: number[] = [];
    let start = -1;
    let tagAt = -1;
    const close = (end: number): void => {
        if (start < 0 || tagAt < 0 || end <= tagAt) { return; }
        const t = event[tagAt];
        const tag = typeof t === "string" ? t : Array.isArray(t) && typeof t[0] === "number" ? event[t[0]] : null;
        if (typeof tag === "string" && tag.split("~")[0] === "STYLE") { out.push(end); }
    };
    let lastWasNumber = false;
    for (let i = 2; i < event.length; i++) {
        const isNumber = typeof event[i] === "number";
        if (isNumber && !lastWasNumber) { close(i - 1); start = i; tagAt = -1; }
        else if (!isNumber && lastWasNumber) { tagAt = i; }
        lastWasNumber = isNumber;
    }
    close(event.length - 1);
    return out;
}

// SHA-256 over the string's UTF-8 bytes, synchronous (crypto.subtle is async, and an upload is built in one go).
const K: number[] = [];
const H0: number[] = [];
for (let n = 2, c = 0; c < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) { if (n % d === 0) { prime = false; break; } }
    if (!prime) { continue; }
    const frac = (x: number): number => ((x - Math.floor(x)) * 0x100000000) | 0;
    if (c < 8) { H0[c] = frac(Math.pow(n, 1 / 2)); }
    K[c++] = frac(Math.pow(n, 1 / 3));
}
const ror = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

export function sha256(s: string): string {
    const b = new TextEncoder().encode(s);
    const words: number[] = [];
    for (let i = 0; i < b.length; i++) { words[i >> 2] = (words[i >> 2] ?? 0) | (b[i]! << ((3 - (i & 3)) * 8)); }
    words[b.length >> 2] = (words[b.length >> 2] ?? 0) | (0x80 << ((3 - (b.length & 3)) * 8));
    const total = ((b.length + 8) >> 6) * 16 + 16;
    words[total - 2] = Math.floor(b.length / 0x20000000);
    words[total - 1] = (b.length * 8) >>> 0;
    const h = H0.slice();
    const w: number[] = [];
    for (let j = 0; j < total; j += 16) {
        let a = h[0]!, bb = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
        for (let i = 0; i < 64; i++) {
            if (i < 16) { w[i] = (words[j + i] ?? 0) | 0; } else {
                const w15 = w[i - 15]!, w2 = w[i - 2]!;
                w[i] = (w[i - 16]! + (ror(w15, 7) ^ ror(w15, 18) ^ (w15 >>> 3)) + w[i - 7]! + (ror(w2, 17) ^ ror(w2, 19) ^ (w2 >>> 10))) | 0;
            }
            const t1 = (hh + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
            const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
            hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
        }
        h[0] = (h[0]! + a) | 0; h[1] = (h[1]! + bb) | 0; h[2] = (h[2]! + c) | 0; h[3] = (h[3]! + d) | 0;
        h[4] = (h[4]! + e) | 0; h[5] = (h[5]! + f) | 0; h[6] = (h[6]! + g) | 0; h[7] = (h[7]! + hh) | 0;
    }
    return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
