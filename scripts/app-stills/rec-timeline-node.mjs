// CVL-478 row 2: a /rec.js recording's timeline in Node, built by the replay player's own code (the vendored
// clarity-decode + clarity-visualize merge + packages/tracker/src/rec-timeline.ts, bundled with build-player.mjs's
// aliases), so a demo visit's list row can be checked against what the player will show for its recording.
import { build } from 'esbuild';
import { playerBuildOptions } from '../../packages/tracker/build-player.mjs';

const SRC = new URL('../../packages/tracker/src/', import.meta.url).pathname;
let lib;
async function player() {
  if (!lib) {
    const out = await build({
      ...playerBuildOptions, entryPoints: undefined, outfile: undefined, write: false, format: 'esm', platform: 'node', minify: false, legalComments: 'none',
      stdin: {
        contents: `export { decode } from 'clarity-decode'; export { Visualizer } from ${JSON.stringify(`${SRC}../vendor/clarity-visualize/src/visualizer.ts`)}; export { EV, buildTimeline, pageOf } from ${JSON.stringify(`${SRC}rec-timeline.ts`)};`,
        resolveDir: SRC, loader: 'ts',
      },
    });
    lib = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
  }
  return lib;
}

/**
 * The player's timeline of `uploads` (as GET /replay answers them), plus what it is built from: each click's words
 * on the whole recording's clock, and the widest screen the recording saw.
 */
export async function timelineOf(uploads) {
  const { decode, Visualizer, EV, buildTimeline, pageOf } = await player();
  const viz = new Visualizer();
  const groups = new Map();
  for (const u of uploads) {
    const key = `${u.e[6]}-${u.e[7]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(u);
  }
  const inputs = [...groups.values()].map((g) => {
    const decoded = g.map((u) => decode(JSON.stringify(u)));
    return pageOf(decoded, viz.merge(decoded).events);
  });
  const timeline = buildTimeline(inputs);
  const clicks = [];
  let width = 0;
  inputs.forEach((p, i) => {
    for (const e of p.events) {
      if (p.end !== undefined && e.time > p.end) continue;
      if (e.event === EV.Click) clicks.push({ t: timeline.pages[i].start + e.time, text: String(e.data?.text ?? '').trim() });
      if (e.event === EV.Resize) width = Math.max(width, Number(e.data?.width) || 0);
    }
  });
  return { timeline, clicks, width };
}
