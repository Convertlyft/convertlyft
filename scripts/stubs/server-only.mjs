// Deliberately empty. `server-only` is a Next.js MARKER package: importing it
// does nothing at run time, and its whole job is to make a build FAIL if a
// module that must stay on the server is pulled into a client bundle.
//
// 42 files under `.archive/web/lib` import it. The archived API is bundled by
// esbuild for a Node serverless runtime where there is no client bundle to be
// pulled into, so the marker has nothing to protect and its absence changes no
// behaviour.
//
// It is stubbed rather than installed, and rather than marked `external`:
//   - installed  — adds a Next.js dependency to a repo that no longer has Next,
//                  for a module whose contents are, exactly, nothing.
//   - external   — leaves `import 'server-only'` in the emitted bundle, which
//                  then throws MODULE_NOT_FOUND on the first request to any
//                  route that touches one of those 42 files. A build-time error
//                  traded for a run-time one.
//
// WHY THIS EXISTS AT ALL, measured 2026-08-24: the build resolved `server-only`
// on a developer machine from `.archive/web/node_modules/`, a gitignored
// leftover from when the Next app was live, and failed on CI where no such
// directory can exist. `deploy-staging.yml` run 32750581746, 10 errors. A build
// input that cannot be installed from the lockfile is not an input, it is a
// local accident.
