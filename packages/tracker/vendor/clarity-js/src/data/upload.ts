import { UploadCallback } from "@clarity-types/core";
import { BooleanFlag, Check, Code, Constant, EncodedPayload, Event, Metric, Setting, Severity, Token, Transit, UploadData, XMLReadyState } from "@clarity-types/data";
import * as clarity from "@src/clarity";
import config from "@src/core/config";
import measure from "@src/core/measure";
import { time } from "@src/core/time";
import { clearTimeout, setTimeout } from "@src/core/timeout";
import compress from "@src/data/compress";
import encode from "@src/data/encode";
import * as envelope from "@src/data/envelope";
import * as data from "@src/data/index";
import * as limit from "@src/data/limit";
import * as metadata from "@src/data/metadata";
import * as metric from "@src/data/metric";
import * as ping from "@src/data/ping";
import * as internal from "@src/diagnostic/internal";
import * as timeline from "@src/interaction/timeline";
import * as region from "@src/layout/region";
import * as style from "@src/layout/style";
import { report } from "@src/core/report";
import { storedGzip } from "@src/data/stored-gzip";
import * as cssOnce from "@src/data/css-once";

let discoverBytes: number = 0;
let playbackBytes: number = 0;
let playback: string[];
let analysis: string[];
let timeout: number = null;
let transit: Transit;
let active: boolean;
let queuedTime: number = 0;
let leanLimit = false;
let pageBytes = 0;
let leanBytes = 0; // Modified by Convertlyft (E3): everything held while lean
let restarting = false; // Modified by Convertlyft (E1, SPEED-SCALE-BUILD): byte budget
// Modified by Convertlyft (CVL-569): a hidden tab's flush past the keepalive budget is compressed instead of handed
// to a beacon, and a page that changes a lot uploads early, 5 s apart at most, so what is left at the leave fits.
const EarlyUploadBytes = 32 * 1024;
const EarlyUploadGap = 5000;
let lastUploadAt = 0;
let droppedReasons: string[] = []; // Modified by Convertlyft (CVL-569): the drops this page has reported
let parkedSequences: number[] = []; // Modified by Convertlyft (CVL-780 Step 2): this page's sequences parked whole
// Modified by Convertlyft (CVL-1075): a floor under the timed gap from the second upload on, set per visit by the
// server's `gap:<ms>` answer line (the site's upload gap trial). 0 = the schedule as it always was. dueAt: when the
// pending timer fires.
let gapFloor = 0;
let dueAt = 0;
export let track: UploadData;

export function start(): void {
    active = true;
    droppedReasons = [];
    parkedSequences = [];
    drainLater();
    lastUploadAt = 0;
    leanBytes = 0;
    restarting = false;
    discoverBytes = 0;
    playbackBytes = 0;
    leanLimit = false;
    queuedTime = 0;
    playback = [];
    analysis = [];
    transit = {};
    track = null;
}

export function queue(tokens: Token[], transmit: boolean = true): void {
    if (!active) {
        return;
    }

    let now = time();
    let type = tokens.length > 1 ? tokens[1] : null;
    // Modified by Convertlyft (CVL-499 S4): a sheet the server acked in this tab goes by its hash (data/css-once.ts).
    let event = JSON.stringify(cssOnce.mark(tokens));

    // Modified by Convertlyft (E3, SPEED-SCALE-BUILD): THE LEAD-UP. While lean, nothing
    // is uploaded and the whole page is held in memory. Past the buffer cap the
    // recorder restarts — a fresh snapshot, an empty buffer — so what it holds is
    // always the most recent stretch of the page, never a stale beginning.
    if (config.lean) {
        leanBytes += event.length;
        if (leanBytes > Setting.PlaybackBytesLimit && !restarting) {
            restarting = true;
            window.setTimeout(() => { clarity.stop(); clarity.start(); }, 0);
        }
    }

    if (!config.lean) {
        leanLimit = false;
    } else if (!leanLimit && playbackBytes + event.length > Setting.PlaybackBytesLimit) {
        internal.log(Code.LeanLimit, Severity.Info);
        leanLimit = true;
    }

    switch (type) {
        case Event.Discover:
            if (leanLimit) { break; }
            discoverBytes += event.length;
        case Event.Box:
        case Event.Mutation:
        case Event.Snapshot:
        case Event.StyleSheetAdoption:
        case Event.StyleSheetUpdate:
        case Event.Animation:
        case Event.CustomElement:
            if (leanLimit) { break; }
            playbackBytes += event.length;
            playback.push(event);
            break;
        default:
            analysis.push(event);
            break;
    }

    // Increment event count metric
    metric.count(Metric.EventCount);

    // Following two checks are precautionary and act as a fail safe mechanism to get out of unexpected situations.
    // Check 1: If for any reason the upload hasn't happened after waiting for 2x the config.delay time,
    // reset the timer. This allows Clarity to attempt an upload again.
    let gap = delay();
    if (now - queuedTime > (gap * 2)) {
        clearTimeout(timeout);
        timeout = null;
    }

    // Transmit Check: When transmit is set to true (default), it indicates that we should schedule an upload
    // However, in certain scenarios - like metric calculation - which are triggered as part of an existing upload
    // We enrich the data going out with the existing upload. In these cases, call to upload comes with 'transmit' set to false.
    if (transmit && timeout === null) {
        if (type !== Event.Ping) { ping.reset(); }
        timeout = setTimeout(upload, gap);
        queuedTime = now;
        dueAt = now + gap; // Modified by Convertlyft (CVL-1075)
        limit.check(playbackBytes);
    }
    // Modified by Convertlyft (CVL-1075): a page snapshot (a new page, a route change) never waits on the gap floor: a
    // timer the floor set is brought forward to when the snapshot would have gone before the floor.
    if (transmit && gapFloor > 0 && type === Event.Discover && timeout !== null && dueAt - now > Setting.MinUploadDelay) {
        clearTimeout(timeout);
        timeout = setTimeout(upload, Setting.MinUploadDelay);
        dueAt = now + Setting.MinUploadDelay;
    }
    // Modified by Convertlyft (CVL-569): a lot waiting: send it now, not when the timer (up to 30 s) says.
    if (transmit && !config.lean && playbackBytes > EarlyUploadBytes && now - lastUploadAt >= EarlyUploadGap) {
        clearTimeout(timeout);
        timeout = setTimeout(upload, 0);
        dueAt = now; // Modified by Convertlyft (CVL-1075)
    }
}

// Modified by Convertlyft (CVL-462 D31): set when the page is left for a page the site skips by Back/Forward. The site
// has usually drawn the skipped page before the recorder hears the move, so the last upload would carry it: dropped,
// with the few seconds of the page left since the previous upload.
let dropFinal = false;
export function dropNextFinal(): void {
    dropFinal = true;
}

export function stop(): void {
    clearTimeout(timeout);
    if (!dropFinal) { upload(true); }
    dropFinal = false;
    discoverBytes = 0;
    playbackBytes = 0;
    leanLimit = false;
    queuedTime = 0;
    playback = [];
    analysis = [];
    transit = {};
    track = null;
    active = false;
}

async function upload(final: boolean = false, leaving: boolean = false): Promise<void> {
    if (!active) {
        return;
    }

    timeout = null;
    // Modified by Convertlyft (E3, SPEED-SCALE-BUILD): a lean page uploads nothing at
    // all — a visit that never triggers costs no request and no storage.
    if (config.lean) { return; }
    lastUploadAt = time(); // Modified by Convertlyft (CVL-569): the early upload's 5 s spacing

    // Check if we can send playback bytes over the wire or not
    // For better instrumentation coverage, we send playback bytes from second sequence onwards
    // And, we only send playback metric when we are able to send the playback bytes back to server
    let sendPlaybackBytes = config.lean === false && playbackBytes > 0 && (playbackBytes < Setting.MaxFirstPayloadBytes || envelope.data.sequence > 0);
    if (sendPlaybackBytes) { metric.max(Metric.Playback, BooleanFlag.True); }

    // CAUTION: Ensure "transmit" is set to false in the queue function for following events
    // Otherwise you run a risk of infinite loop.
    region.compute();
    timeline.compute();
    data.compute();
    style.compute();

    // Treat this as the last payload only if final boolean was explicitly set to true.
    // In real world tests, we noticed that certain third party scripts (e.g. https://www.npmjs.com/package/raven-js)
    // could inject function arguments for internal tracking (likely stack traces for script errors).
    // For these edge cases, we want to ensure that an injected object (e.g. {"key": "value"}) isn't mistaken to be true.
    let last = final === true;
    
    // In some cases envelope has null data because it's part of the shutdown process while there's one upload call queued which might introduce runtime error
    if(!envelope.data) return;

    let e = JSON.stringify(envelope.envelope(last));

    // Rotate buffers BEFORE serializing/awaiting compress.
    // `await compress(payload)` below yields the event loop, during which concurrent
    // queue() calls can run. If we snapshot-then-await-then-reassign (`analysis = []`),
    // those concurrent pushes land in the soon-to-be-orphaned array reference and are silently lost.
    // By swapping the bindings up front, the pending arrays are local-only and concurrent pushes
    // land in the fresh module-level arrays, where they ride out in the next upload.
    let pendingAnalysis = analysis;
    analysis = [];

    let pendingPlayback: string[];
    if (sendPlaybackBytes) {
        pendingPlayback = playback;
        playback = [];
        cssOnce.rotated(); // Modified by Convertlyft (CVL-499 S4): at most 50 sheets named an upload
        playbackBytes = 0;
        discoverBytes = 0;
        leanLimit = false;
    }

    let a = "[" + pendingAnalysis.join() + "]";
    let p = sendPlaybackBytes ? "[" + pendingPlayback!.join() + "]" : Constant.Empty;
    // Modified by Convertlyft (E1, SPEED-SCALE-BUILD): a page past its byte budget stops recording.
    pageBytes += p.length;
    // Modified by Convertlyft (CVL-513): inactive FIRST. limit.trigger stops the recorder, and stopping runs upload(true)
    // (stop() above) while still active and still past the budget: it triggered again, without end ("Maximum call stack
    // [removed when published: a note that named a real site or a private business detail]
    if (pageBytes > Setting.PageBytesBudget) { active = false; limit.trigger(Check.Shutdown); return; }

    let encoded: EncodedPayload = {e, a, p};

    // Get the payload ready for sending over the wire
    // We also attempt to compress the payload if it is not the last payload and the browser supports it
    // In all other cases, we continue to send back string value
    let payload = stringify(encoded);
    // Modified by Convertlyft (CVL-499 S4): an upload whose answer the page may never read (the last one, a leaving
    // flush), or one handed to a callback, names no sheet: a 409 there could not be resent, so every sheet goes in full.
    if (last || leaving || typeof config.upload !== Constant.String) { payload = cssOnce.unmark(payload); }
    let sequence = envelope.data.sequence;
    // Modified by Convertlyft (E4, SPEED-SCALE-BUILD): every payload is gzipped,
    // the last one too, and a browser that cannot gzip sends nothing: we never
    // fall back to sending page content uncompressed.
    if (typeof config.upload !== Constant.String) { send(payload, null, sequence, last); return; }
    // Modified by Convertlyft (E4): leaving the page, the body is built synchronously (stored gzip)
    // and handed to keepalive or a beacon at once — an await here outlives the page. The final
    // upload is a leaving one too: pagehide stops the recorder before visibilitychange flushes.
    const now = leaving || last;
    let zipped = now ? storedGzip(payload) : await compress(payload);
    // For final (beacon) payloads, If size is too large, we need to remove playback data
    // Modified by Convertlyft (CVL-780): measured on the body, in bytes, as a beacon and the page's keepalive budget
    // measure it. The string's length counted UTF-16 units, so text outside ASCII (2-3 bytes a unit) went out over
    // 64 KiB and the beacon refused all of it. The trim is reported, once a page: the playback of that stretch is lost.
    if (last && encoded.p.length > 0 && zipped.length > Setting.MaxBeaconPayloadBytes) {
        // CVL-780 Step 2: the full body is parked for the next page (it overwrites the trimmed one: same envelope).
        const kept = park(config.upload as string, zipped, sequence);
        dropped(config.upload as string, kept ? "trimmed_parked" : "trimmed", 0, zipped.length, 0, Date.now());
        encoded.p = Constant.Empty;
        payload = cssOnce.unmark(stringify(encoded)); // CVL-499 S4: the last upload names no sheet
        zipped = storedGzip(payload);
    }
    // Modified by Convertlyft (CVL-569): a hidden tab's flush past the keepalive budget is compressed and sent on the
    // ordinary path (a hidden page usually lives on). A beacon refuses over 64 KB, and under it shares the page's one
    // 64 KB quota with the heatmap's beacon on the same visibilitychange (review of #2061): refused, that stretch is
    // lost. The last upload (the page is unloading) keeps the sync path.
    let sendNow = now;
    if (zipped && leaving && !last && zipped.length > KeepaliveBytes) {
        const small = await compress(payload);
        if (small) { zipped = small; sendNow = false; }
    }
    if (!zipped) { return; }
    // Modified by Convertlyft (CVL-932): past the server's cap, the playback goes up in halves (split below).
    if (!sendNow && zipped.length > MaxUploadBytes && encoded.p.length > 0) { await split(e, a, pendingPlayback!); return; }
    metric.sum(Metric.TotalBytes, zipped.length);
    send(payload, zipped, sequence, last, sendNow);
}

// Modified by Convertlyft (CVL-932, CVA-207): /api/replay/rec refuses a body over 2 MiB (INGEST_BODY_MAX_BYTES: 413
// `too_large`), and a 4xx stops the page's recording, so the rest of the visit was lost. A browser whose gzip comes back
// unusable sends stored gzip (data/compress.ts, CVL-882): the text at full size. An upload past MaxUploadBytes (the cap
// less 256 KiB of headroom) goes as two, its playback halved, the second half under the next sequence, halving again
// until each fits. One event past it alone cannot be cut: reported (`too_large`) and the page stops, as past its budget.
const MaxUploadBytes = 1792 * 1024;

async function split(e: string, a: string, events: string[]): Promise<void> {
    const half = Math.ceil(events.length / 2);
    const parts = [events.slice(0, half), events.slice(half)];
    for (let i = 0; i < 2 && active; i++) {
        if (parts[i].length === 0) { continue; }
        const env = i === 0 ? e : JSON.stringify(envelope.envelope(false));
        const an = i === 0 ? a : "[]";
        const payload = stringify({ e: env, a: an, p: "[" + parts[i].join() + "]" });
        const zipped = await compress(payload);
        if (!zipped) { return; }
        if (zipped.length <= MaxUploadBytes) {
            metric.sum(Metric.TotalBytes, zipped.length);
            send(payload, zipped, (JSON.parse(env) as number[])[1], false);
        } else if (parts[i].length > 1) {
            await split(env, an, parts[i]);
        } else {
            dropped(config.upload as string, "too_large", 0, zipped.length, 0, Date.now());
            active = false;
            limit.trigger(Check.Shutdown);
            return;
        }
    }
}

// Modified by Convertlyft (E4, SPEED-SCALE-BUILD): send what is queued now — the
// tab is being hidden or frozen, and a mobile browser may never fire pagehide.
export function flush(): void {
    if (!active || timeout === null) { return; }
    clearTimeout(timeout);
    upload(false, true);
}

function stringify(encoded: EncodedPayload): string {
    return encoded.p.length > 0 ? '{"e":' + encoded.e + ',"a":' + encoded.a + ',"p":' + encoded.p + '}' : '{"e":' + encoded.e + ',"a":' + encoded.a + '}';
}

// Modified by Convertlyft (E4, SPEED-SCALE-BUILD): the transport. One upload in
// flight at a time, in sequence order (the envelope's sequence lets the server
// spot a gap); a keepalive fetch while the body fits the page's keepalive budget,
// else sendBeacon for the last payload; three retries on a 5xx or a network failure, backing off 2 s, 8 s, 32 s (±25%)
// (CVL-513(c): one retry after 2 s lost every upload of a minute-long database blip);
// a 4xx or an END answer stops the page's recording.
const KeepaliveBytes = 51 * 1024;
let inFlight: Promise<void> = Promise.resolve();
// Modified by Convertlyft (CVL-780): the recorder's own keepalive bodies that the browser still counts against the
// page's one 64 KiB keepalive budget: from the fetch until its answer's body is read, or the fetch fails. A drop report
// carries it (`inflight`), so a refusal shows whose bytes filled the budget. Beacons are not counted (their delivery is
// never seen), nor the tracker's, the heatmap's or the site's own requests, which spend the same budget.
let keepaliveInFlight = 0;
// Modified by Convertlyft (CVL-499 S4): by sequence, each upload in flight that names sheets (data/css-once.ts).
const namedPayloads: { [sequence: number]: string } = {};

function send(payload: string, zipped: Uint8Array, sequence: number, last: boolean = false, leaving: boolean = false): void {
    if (typeof config.upload === Constant.String) {
        const url = config.upload as string;
        // Leaving the page there is no time to wait for an earlier upload: send this one now.
        if (leaving) { post(url, zipped, sequence, last, 0, true); return; }
        // Modified by Convertlyft (CVL-499 S4): an upload that names sheets is kept until answered, for a 409's resend.
        if (cssOnce.named(payload)) { namedPayloads[sequence] = payload; }
        inFlight = inFlight.then(() => post(url, zipped, sequence, last, 0)).then(() => { delete namedPayloads[sequence]; });
    } else if (config.upload) {
        const callback = config.upload as UploadCallback;
        callback(payload);
        done(sequence);
    }
}

async function post(url: string, body: Uint8Array, sequence: number, last: boolean, attempt: number, leaving: boolean = false, started: number = Date.now()): Promise<void> {
    const inflight = keepaliveInFlight; // CVL-780: the recorder's own bytes in flight beside this send
    try {
        if ((last || leaving) && body.length > KeepaliveBytes && navigator && navigator["sendBeacon"]) {
            const queued = navigator.sendBeacon.bind(navigator)(url, new Blob([body], { type: "text/plain" }));
            if (queued) { done(sequence); dropped(url, "beacon", 0, body.length, attempt + 1, started, inflight); return; }
            // CVL-780 Step 2: refused, it is parked for the next page; a sequence already parked whole (trimmed) is covered.
            if (parkedSequences.indexOf(sequence) >= 0) { return; }
            // Only the page's LAST upload parks (review of #2332): a leaving flush that reached the beacon (no CompressionStream to
            // recompress it) is lost as before, so a page parks at most one body.
            dropped(url, last && park(url, body, sequence) ? "beacon_refused_parked" : "beacon_refused", 0, body.length, attempt + 1, started, inflight);
            return;
        }
        const keepalive = body.length <= KeepaliveBytes;
        let res: Response;
        let text: string;
        if (keepalive) { keepaliveInFlight += body.length; }
        const sent = Date.now();
        try {
            // text/plain keeps this a simple cross-origin request (no preflight).
            res = await fetch(url, { method: "POST", body, keepalive, credentials: "omit", headers: { "content-type": "text/plain" } });
            // CVL-780: every answer is read, a 5xx or 4xx too. Chromium frees an answered keepalive's bytes from the page's
            // 64 KiB keepalive budget as soon as its body is read; left unread, ~25-125 ms after the answer (measured,
            // Chromium 151). A small gain: the page's last upload and leave beacons have that room sooner.
            // CVL-513 (review of #1666): a body that fails to read is not a failed send.
            text = await res.text().catch(() => "");
        } finally {
            if (keepalive) { keepaliveInFlight -= body.length; }
        }
        if (res.status >= 500 && attempt < Setting.RetryLimit) { await wait(backoff(attempt)); return post(answered(url, res, sent), body, sequence, last, attempt + 1, false, started); }
        if (res.status >= 500) { dropped(url, "retries", res.status, body.length, attempt + 1, started, inflight); return; }
        // Modified by Convertlyft (CVL-499 S4): a 409 lists the sheets this upload named that the server does not hold
        // (none: a malformed or over-long list). They are forgotten, and the same upload goes again with every sheet in
        // full: it names nothing, so it cannot meet a 409 again. Any other 4xx stops the recording, as before.
        const full = res.status === 409 ? namedPayloads[sequence] : undefined;
        if (full !== undefined) {
            delete namedPayloads[sequence];
            cssOnce.forget(text.split(","));
            const plain = cssOnce.unmark(full);
            const again = (await compress(plain)) || storedGzip(plain);
            if (again) { return post(url, again, sequence, last, attempt + 1, false, started); }
        }
        if (res.status >= 400 && res.status < 500) { dropped(url, "refused", res.status, body.length, attempt + 1, started, inflight); limit.trigger(Check.Server); return; }
        if (res.ok) {
            // CVL-513 (review of #1666): the upload is stored once it is answered 200; a retry would store it twice.
            if (text) { response(text); }
            done(sequence);
        }
    } catch (error) {
        if (!last && attempt < Setting.RetryLimit) { await wait(backoff(attempt)); return post(url, body, sequence, last, attempt + 1, false, started); }
        // CVL-780 Step 2: the page's last upload is parked for the next page; a sequence already parked whole is covered.
        if (last && parkedSequences.indexOf(sequence) >= 0) { return; }
        dropped(url, last && park(url, body, sequence) ? "network_parked" : "network", 0, body.length, attempt + 1, started, inflight);
    }
}

// Modified by Convertlyft (CVL-569): an upload this page gives up (5xx or no answer after the last retry, a 4xx, or a
// last upload past the keepalive budget handed to sendBeacon, whose answer is never seen) is reported once per reason a
// page, to the same endpoint, as a keepalive POST with no body (it outlives the page, as the uploads do): the
// endpoint's own k and s, the reason and its numbers. Never the visitor's v, an address or page text. /api/replay/rec
// answers it with a named signal and stores nothing. CVL-780: also a last upload sent without its playback (`trimmed`),
// and every report carries the recorder's own keepalive bytes in flight beside the send (`inflight`).
export function dropped(url: string, reason: string, status: number, bytes: number, attempts: number, started: number, inflight: number = keepaliveInFlight): void {
    // CVL-780 Step 2 (review R1): a page parks at most ONE body (its last upload; a trimmed one's refused send is covered
    // by the full body parked first), so once a page per reason is also once per body, the unit late_delivered counts.
    if (droppedReasons.indexOf(reason) >= 0) { return; }
    droppedReasons.push(reason);
    try {
        const k = /[?&]k=([^&]*)/.exec(url);
        const s = /[?&]s=([^&]*)/.exec(url);
        if (!k || !s) { return; }
        const report = url.split("?")[0] + "?k=" + k[1] + "&s=" + s[1] + "&drop=" + reason + "&status=" + status + "&bytes=" + bytes
            + "&attempts=" + attempts + "&ms=" + Math.max(0, Math.round(Date.now() - started)) + "&inflight=" + inflight;
        fetch(report, { method: "POST", keepalive: true, credentials: "omit" }).catch(() => undefined);
    } catch {
        // a report never touches the page
    }
}

// Modified by Convertlyft (CVL-569, owner 7 Nov: chase the 504s): the retry of an upload answered 5xx names that answer,
// `prev=<status>.<type>.<sw>.<ms>`, replacing any earlier one: the Response's type (`cors` is a real cross-origin answer;
// `default` is one a service worker or a page script made), whether a service worker controls the page (2: unreadable)
// and that attempt's time. The tag's 504s were in no request log of ours, and a Vercel-made error has no CORS header a
// page could read. It rides the retry: no request of its own. Never the visitor's v or page text.
function answered(url: string, res: Response, sent: number): string {
    let sw = 2;
    try { sw = navigator.serviceWorker && navigator.serviceWorker.controller ? 1 : 0; } catch { /* unreadable */ }
    return url.replace(/&prev=[^&]*/, "") + "&prev=" + res.status + "." + res.type + "." + sw + "." + Math.max(0, Math.round(Date.now() - sent));
}

/** The wait before retry `attempt + 1`: 2 s, 8 s, 32 s, each ±25% so a blip's visitors do not all retry at once. */
export function backoff(attempt: number): number {
    return 2000 * 4 ** attempt * (0.75 + Math.random() * 0.5);
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}

function done(sequence: number): void {
    // If we everything went successfully, and it is the first sequence, save this session for future reference
    if (sequence === 1) {
        metadata.save();
        metadata.callback();
    }
}

function delay(): number {
    // Progressively increase delay as we continue to send more payloads from the client to the server
    // If we are not uploading data to a server, and instead invoking UploadCallback, in that case keep returning configured value
    let gap = config.lean === false && discoverBytes > 0 ? Setting.MinUploadDelay : envelope.data.sequence * config.delay;
    // Modified by Convertlyft (CVL-1075): the floor holds back only the timer: never the first upload (the server starts
    // or ENDs the recording on it), never a page snapshot waiting (discoverBytes). The early upload (CVL-569) and the
    // leave flush (E4) still send at once.
    let floor = envelope.data.sequence > 0 && discoverBytes === 0 ? gapFloor : 0;
    return typeof config.upload === Constant.String ? Math.max(Math.min(gap, Setting.MaxUploadDelay), floor, Setting.MinUploadDelay) : config.delay;
}

// Modified by Convertlyft (CVL-1075): set the floor, in ms; anything but a finite number above 0 clears it (`gap:0` is
// the trial's rollback, on the very next answer). Capped at the 30 s the timer never passes anyway.
function gap(ms: number): void {
    gapFloor = typeof ms === "number" && ms > 0 && ms < Infinity ? Math.min(ms, Setting.MaxUploadDelay) : 0;
}

function response(payload: string): void {
    // Modified by Convertlyft (E1, SPEED-SCALE-BUILD): only END and UPGRADE are
    // honoured. Upstream also let the server run actions, extract page content,
    // load modules and force snapshots; our server never needs to.
    let lines = payload && payload.length > 0 ? payload.split("\n") : [];
    for (var line of lines) {
        // Modified by Convertlyft (CVL-499 S4): `css:<hashes>`, the sheets this site's server holds, named from now on.
        if (line && line.indexOf("css:") === 0) { cssOnce.ack(line.slice(4)); continue; }
        // Modified by Convertlyft (CVL-1075): `gap:<ms>`, this visit's upload gap floor (0 = none), on every answer.
        if (line && line.indexOf("gap:") === 0) { gap(Number(line.slice(4))); continue; }
        let parts = line && line.length > 0 ? line.split(/ (.*)/) : [Constant.Empty];
        switch (parts[0]) {
            case Constant.End:
                limit.trigger(Check.Server);
                break;
            case Constant.Upgrade:
                clarity.upgrade(Constant.Auto);
                break;
        }
    }
}

// Modified by Convertlyft (CVL-780 Step 2, owner 7 Nov): a page's last upload that the browser refused or could not
// send is PARKED in this tab's sessionStorage and sent on the next page of the tab, after its load and an idle moment
// (review R4: never in the page's own start). The tracker's own retry queue (tracker.ts, localStorage `cvl_q`) is the
// idiom (R6): one key, a JSON array, the oldest out past the cap, every storage call in try/catch. Each body goes back
// to its own upload URL with `&late=1`; the server stores it at the path its envelope names, so it overwrites and never
// adds (R3). Removed on a 2xx, a 4xx or END; kept on a 5xx or a network failure; past 30 minutes, removed unsent (the
// recording packs 66 minutes after it settles, rec-pack.ts, so a late body always lands before its pack: R2).
const ParkKey = "cvl_rp";
const ParkMaxChars = 262_144; // 256 KB of base64 across the tab's parked bodies
const ParkTtlMs = 30 * 60_000;
const ParkIdleMs = 5_000;
type Parked = { i: string; u: string; b: string; t: number };
let draining = false;

function parkedList(): Parked[] {
    try {
        const list = JSON.parse(sessionStorage.getItem(ParkKey) || "[]");
        return Array.isArray(list) ? list : [];
    } catch { return []; }
}

function parkedSave(list: Parked[]): boolean {
    try {
        if (list.length > 0) { sessionStorage.setItem(ParkKey, JSON.stringify(list)); } else { sessionStorage.removeItem(ParkKey); }
        return true;
    } catch { return false; }
}

/** Park one body for the next page. False when it is too big, or storage is blocked or full: then it is lost, as before. */
function park(url: string, body: Uint8Array, sequence: number): boolean {
    let bin = "";
    for (let i = 0; i < body.length; i += 0x8000) { bin += String.fromCharCode.apply(null, Array.prototype.slice.call(body.subarray(i, i + 0x8000))); }
    const b = btoa(bin);
    if (b.length > ParkMaxChars) { return false; }
    const now = Date.now();
    const list = parkedList().filter(e => now - e.t <= ParkTtlMs);
    list.push({ i: now.toString(36) + Math.random().toString(36).slice(2, 8), u: url, b, t: now });
    let chars = 0;
    for (const e of list) { chars += e.b.length; }
    while (chars > ParkMaxChars && list.length > 1) { chars -= list.shift().b.length; }
    if (!parkedSave(list)) { return false; }
    parkedSequences.push(sequence);
    return true;
}

function drainLater(): void {
    if (typeof window === "undefined" || typeof document === "undefined") { return; }
    const later = (): void => {
        const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number }).requestIdleCallback;
        if (typeof idle === "function") { idle(() => { void drain(); }, { timeout: ParkIdleMs }); } else { setTimeout(() => { void drain(); }, ParkIdleMs); }
    };
    if (document.readyState === "complete") { later(); } else { window.addEventListener("load", later, { once: true }); }
}

async function drain(): Promise<void> {
    if (draining) { return; }
    draining = true;
    try {
        for (const e of parkedList()) {
            if (!active) { return; }
            if (Date.now() - e.t <= ParkTtlMs) {
                let status = 0;
                try {
                    const bin = atob(e.b);
                    const body = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) { body[i] = bin.charCodeAt(i); }
                    const res = await fetch(e.u + "&late=1", { method: "POST", body, credentials: "omit", headers: { "content-type": "text/plain" } });
                    status = res.status;
                    await res.text().catch(() => "");
                } catch { status = 0; }
                if (status === 0 || status >= 500) { continue; } // kept: the next page tries again
            }
            parkedSave(parkedList().filter(x => x.i !== e.i));
        }
    } finally { draining = false; }
}
