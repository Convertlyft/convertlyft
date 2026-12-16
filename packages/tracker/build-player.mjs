// E6 (SPEED-SCALE-BUILD): builds the replay player that reads /rec.js recordings —
// the vendored clarity-visualize + clarity-decode 0.8.71 behind our shell
// (src/rec-player.ts) — into apps/web/public/rec-player.js, served at
// /app/rec-player.js and run only inside the sandboxed /app/rec-player.html.
// usage: node packages/tracker/build-player.mjs [outfile]
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.join(here, 'vendor');
const out = process.argv[2] ?? path.join(here, '..', '..', 'apps', 'web', 'public', 'rec-player.js');

/** The vendored packages import each other by their npm names. */
const aliases = {
  'clarity-js': path.join(vendor, 'clarity-js', 'types', 'runtime.ts'),
  'clarity-decode': path.join(vendor, 'clarity-decode', 'src', 'index.ts'),
};
const typePaths = {
  'clarity-js/types/': path.join(vendor, 'clarity-js', 'types'),
  'clarity-decode/types/': path.join(vendor, 'clarity-decode', 'types'),
};

export const playerBuildOptions = {
  entryPoints: [path.join(here, 'src', 'rec-player.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2019',
  outfile: out,
  loader: { '.svg': 'text', '.css': 'text' },
  legalComments: 'eof',
  logLevel: 'warning',
  plugins: [
    {
      name: 'clarity-aliases',
      setup(b) {
        b.onResolve({ filter: /^clarity-(js|decode)(\/types\/[a-z]+)?$/ }, (args) => {
          if (aliases[args.path]) return { path: aliases[args.path] };
          for (const [prefix, dir] of Object.entries(typePaths)) {
            if (args.path.startsWith(prefix)) return { path: path.join(dir, `${args.path.slice(prefix.length)}.ts`) };
          }
          return undefined;
        });
      },
    },
  ],
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build(playerBuildOptions);
}
