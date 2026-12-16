#!/usr/bin/env node
/**
 * Refresh `apps/web/src/dashboard/seo/crawler-issues.json` — the committed
 * snapshot of the crawler's issue catalogue.
 *
 * The copy table (`apps/web/src/dashboard/seo/copy-table.js`) must have a row
 * for every id the crawler can send, and `apps/web/tests/seo-copy-table.test.ts`
 * fails CI when it does not. That test reads this file, so this file is the
 * contract. It is generated rather than hand-kept because a hand-kept copy of
 * 250 ids drifts silently, and the drift only shows up on a customer's screen.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Run it after pulling the crawler, commit the diff, and write copy for any new
 * id before it can render.
 */

import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const crawlerPath = process.argv[2];
if (!crawlerPath) {
  console.error('usage: node scripts/sync-crawler-issues.mjs <path-to-site-crawler-checkout>');
  process.exit(2);
}

const root = resolve(crawlerPath);
const out = resolve('apps/web/src/dashboard/seo/crawler-issues.json');

const commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();

// Read the catalogue out of the crawler's own module rather than parsing its
// source: the ids live in two places there (CHECK_TO_ISSUE's values and the
// ISSUES registry) and only the module knows the union.
// The module path is assembled rather than written as a literal: this file is
// scanned by scripts/tests/scripts-imports.test.ts, which reads a
// `from '<relative path>'` anywhere in a script as that script's own import and
// then fails because the path does not exist HERE. It is the crawler's path,
// inside a program this script writes into the crawler's checkout.
const ISSUES_MODULE = JSON.stringify(['.', 'src', 'audit', 'issues'].join('/'));
// CVL-444 S33: the crawler's legacy page-type labels ride in the same snapshot (expert-rows.js LEGACY_TYPES must
// name one of the 17 for each; apps/web/tests/page-types-seo-grid.test.ts).
const PAGE_TYPE_MODULE = JSON.stringify(['.', 'src', 'audit', 'page-type'].join('/'));
const dump = `
import { CHECK_TO_ISSUE, issuesByCategory } from ${ISSUES_MODULE};
import { PAGE_TYPES } from ${PAGE_TYPE_MODULE};
const ids = new Set(Object.values(CHECK_TO_ISSUE));
const titles = {};
for (const [, list] of issuesByCategory()) for (const i of list) { ids.add(i.id); titles[i.id] = i.title; }
console.log(JSON.stringify({ ids: [...ids].sort(), titles: Object.fromEntries(Object.entries(titles).sort()), pageTypes: [...PAGE_TYPES] }));
`;
const scriptPath = resolve(root, '.sync-crawler-issues.tmp.ts');
writeFileSync(scriptPath, dump);
let ids;
let titles;
let pageTypes;
try {
  ({ ids, titles, pageTypes } = JSON.parse(
    // tsx straight out of the crawler's own node_modules. `npx` is a .cmd on
    // Windows and Node 24 refuses to spawn one without a shell.
    execFileSync(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), scriptPath], {
      cwd: root,
      encoding: 'utf8',
    }),
  ));
} finally {
  rmSync(scriptPath, { force: true });
}

writeFileSync(
  out,
  `${JSON.stringify(
    {
      _comment:
        "The crawler's issue catalogue, snapshotted from site-crawler src/audit/issues.ts. Regenerate with scripts/sync-crawler-issues.mjs. Every id here must have a copy-table row (apps/web/tests/seo-copy-table.test.ts).",
      crawlerCommit: commit,
      ids,
      // CVL-787 VS2: the title the scorer gives each id, the words a free result shows ("Fix these first"). The
      // /seo-audit example card names its issues by these (apps/web/tests/seo-audit-example-cvl787.test.ts).
      titles,
      pageTypes: {
        _comment:
          "The crawler's legacy page-type labels (site-crawler src/audit/page-type.ts PAGE_TYPES), the keys page_type_<label> and judged_page_type_<label> carry. Every one must name one of the 17 (expert-rows.js LEGACY_TYPES; apps/web/tests/page-types-seo-grid.test.ts).",
        crawlerCommit: commit,
        labels: pageTypes,
      },
    },
    null,
    2,
  )}\n`,
);

console.log(`wrote ${ids.length} ids from ${commit.slice(0, 8)}`);
