import { Constant } from "@clarity-types/data";
import { storedGzip } from "./stored-gzip";

const supported = Constant.CompressionStream in window;

export default async function(input: string): Promise<Uint8Array> {
    try {
        if (supported) {
            // Create a readable stream from given input string and
            // pipe it through text encoder and compression stream to gzip it
            const stream = new ReadableStream({async start(controller) {
                controller.enqueue(input);
                controller.close();
            }}).pipeThrough(new TextEncoderStream()).pipeThrough(new window[Constant.CompressionStream]("gzip"));
            const out = new Uint8Array(await new Response(stream).arrayBuffer());
            // Modified by Convertlyft (CVL-882): Safari 16 can hand back the gzip cut short (its first 16 KiB chunk,
            // no trailer), which the server cannot open. A whole gzip ends with the input's length in UTF-8 bytes
            // (ISIZE); a body that does not goes as stored gzip, the text uncompressed in a valid gzip frame.
            const n = out.length;
            return n >= 18 && new DataView(out.buffer).getUint32(n - 4, true) === new TextEncoder().encode(input).length >>> 0 ? out : storedGzip(input);
        }
    } catch { /* do nothing */ }
    return null;
}
