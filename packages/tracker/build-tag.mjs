// T3 (SPEED-SCALE-BUILD, tracking tag): builds the tag in dependency order, so every file carries the
// content hash of the files it loads (`?v=<hash>`, src/ver.ts), copies the artifacts to
// apps/web/public (the committed, served copies) and writes those same hashes into the exact-hash
// `immutable` rules in staging/vercel.json.
//
//   leaves: heatmap.js picker.js rec.js swap.js   (replay.js, the legacy cvl recorder, retired: CVL-582 S11)
//   main:   tracker-main.js   loads /rec.js /heatmap.js
//   boots:  tracker.js        LITE (boot-lite.ts): loads /tracker-main.js /picker.js /swap.js (preview only), preloads /rec.js
//           tracker-swaps.js  FULL (boot.ts, swap engine): loads /tracker-main.js /picker.js, preloads /rec.js
//   Boots are never versioned: the snippet names tracker.js, and the serve route reads tracker-swaps.js.
//
// Each artifact's define holds ONLY the files it loads, so a lane rebuild rehashes only what reaches it.
// vercel.json is edited in place — only the 10-hex `value` of each file's rule — so the rest of that
// file (written by other lanes) is never reformatted. scripts/tests/tag-versions.test.ts checks the
// three agree: the URL each artifact asks for, the rule, and the file's own bytes.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const pub = path.join(here, '..', '..', 'apps', 'web', 'public');
const vercelJson = path.join(here, '..', '..', 'staging', 'vercel.json');
mkdirSync(dist, { recursive: true });
mkdirSync(pub, { recursive: true });

const hash = {};
async function one(entry, file, loads = []) {
  const V = Object.fromEntries(loads.map((f) => [f, hash[f]]));
  const r = await build({
    entryPoints: [path.join(here, 'src', entry)],
    bundle: true, minify: true, format: 'iife', target: 'es2017', write: false,
    ...(loads.length ? { define: { __CVL_V__: JSON.stringify(V) } } : {}),
  });
  const text = r.outputFiles[0].text;
  writeFileSync(path.join(dist, file), text);
  writeFileSync(path.join(pub, file), text);
  hash['/' + file] = createHash('sha256').update(text).digest('hex').slice(0, 10);
}

for (const [entry, file] of [['heatmap.ts', 'heatmap.js'], ['picker.ts', 'picker.js'], ['rec-entry.js', 'rec.js'], ['swap-entry.ts', 'swap.js']]) {
  await one(entry, file);
}
await one('tracker.ts', 'tracker-main.js', ['/rec.js', '/heatmap.js']);
await one('boot-lite.ts', 'tracker.js', ['/tracker-main.js', '/picker.js', '/swap.js', '/rec.js']);
await one('boot.ts', 'tracker-swaps.js', ['/tracker-main.js', '/picker.js', '/rec.js']);

let vj = readFileSync(vercelJson, 'utf8');
for (const f of ['tracker-main.js', 'rec.js', 'heatmap.js', 'picker.js', 'swap.js']) {
  const src = '/' + f.replace('.', '\\\\.');
  const re = new RegExp(`("source": "${src.replace(/[\\/.]/g, (c) => '\\' + c)}",\\s*"has": \\[\\{ "type": "query", "key": "v", "value": ")[0-9a-f]{10}(")`);
  if (!re.test(vj)) throw new Error(`staging/vercel.json has no exact-hash rule for /${f}`);
  vj = vj.replace(re, `$1${hash['/' + f]}$2`);
}
writeFileSync(vercelJson, vj);
console.log(JSON.stringify(hash));
