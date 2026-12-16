// CVL-403 S5: the classifier on Common Crawl forms the model never trained on (scripts/form-bits/warc-paths-heldout.txt,
// extracted with extract.py). BEFORE needs the classifier as it was before CVL-403:
//   git show 9e0f6a8f7:packages/db/src/page-types/tag-forms.ts > /tmp/tag-forms-old.ts
// Run from the repo root: node_modules/.bin/vite-node scripts/form-bits/heldout.ts -- <heldout dir> [/tmp/tag-forms-old.ts]
import { readdirSync, readFileSync } from 'node:fs';
import { classifyForm as newClassify, type FormDesc } from '../../packages/db/src/page-types/tag-forms';
import { bitsPurpose, platformPurpose } from '../../packages/db/src/page-types/form-bits';
const treeFirst = (d: FormDesc) => platformPurpose(d) ?? bitsPurpose(d) ?? newClassify(d);

const args = process.argv.slice(2).filter((a) => a !== '--' && !a.endsWith('heldout.ts'));
const dir = args[0]!;
const oldPath = args[1];
const oldClassify: (d: FormDesc) => string | null = oldPath ? (await import(oldPath)).classifyForm : () => null;
type Row = { host: string; d: { a: string; h: string; m: string; w: string[]; f: string[][]; b: string[] }; hidden: Record<string, string>; stamp: string | null; src: string | null };
const rows: Row[] = [];
const seen = new Set<string>();
for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) for (const line of readFileSync(`${dir}/${f}`, 'utf8').split('\n')) {
  if (!line) continue;
  const r = JSON.parse(line) as Row;
  if (!r.stamp) continue;
  const k = `${r.host}|${JSON.stringify(r.d)}`;
  if (seen.has(k)) continue;
  seen.add(k);
  rows.push(r);
}
// As the tag describes a form: old tag = no hv; new tag = + the platform's hidden form_type / contact[tags].
const base = (r: Row): FormDesc => ({ a: r.d.a, h: r.d.h, m: r.d.m === 'post' ? 'post' : 'get', w: r.d.w, f: r.d.f.map((x) => x.join(':')), b: r.d.b });
const hv = (r: Row) => Object.entries(r.hidden).filter(([k]) => k === 'form_type' || k === 'contact[tags]').map(([k, v]) => `${k}=${v.toLowerCase()}`);
const OK: Record<string, string[]> = { enquiry: ['contact', 'lead'], signup: ['signup'], login: ['login'], password_reset: ['login'], newsletter: ['newsletter'],
  search: ['search'], cart: ['cart'], picker: ['picker'], filter: ['filter'] };
const COUNTS = new Set(['enquiry', 'signup']);
const OLD_NOT_A_FORM = new Set(['cart', 'filter', 'picker', 'calculator', 'search', 'newsletter']);
const oldCounts = (p: string | null) => !(p && OLD_NOT_A_FORM.has(p)); // old rule: counted unless named not-a-form
const newCounts = (p: string | null) => p === 'contact' || p === 'lead' || p === 'signup';

type Tally = { n: number; named: number; right: number; tp: number; fp: number; fn: number };
const t = () => ({ n: 0, named: 0, right: 0, tp: 0, fp: 0, fn: 0 });
const res = { old: t(), new: t(), newNoPlatform: t(), treeFirst: t() } as Record<string, Tally>;
const bySrc: Record<string, Record<string, Tally>> = {};
const add = (k: string, src: string, stamp: string, p: string | null, counts: (p: string | null) => boolean) => {
  for (const x of [res[k]!, ((bySrc[src] ??= {})[k] ??= t())]) {
    x.n++; if (p) x.named++; if (p && OK[stamp]!.includes(p)) x.right++;
    const real = COUNTS.has(stamp), said = counts(p);
    if (real && said) x.tp++; else if (!real && said) x.fp++; else if (real && !said) x.fn++;
  }
};
for (const r of rows) {
  const src = r.src ?? '?';
  add('old', src, r.stamp!, oldClassify(base(r)), oldCounts);
  add('new', src, r.stamp!, newClassify({ ...base(r), hv: hv(r) }), newCounts);
  add('newNoPlatform', src, r.stamp!, newClassify(base(r)), newCounts);
  add('treeFirst', src, r.stamp!, treeFirst({ ...base(r), hv: hv(r) }), newCounts);
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—');
const line = (name: string, x: Tally) => `| ${name} | ${x.n} | ${pct(x.named, x.n)} | ${pct(x.right, x.n)} | ${pct(x.tp, x.tp + x.fp)} | ${pct(x.tp, x.tp + x.fn)} | ${x.fp} |`;
console.log(`Held-out: ${rows.length} platform-named forms from ${new Set(rows.map((r) => r.host)).size} sites (Common Crawl files not used in training)\n`);
console.log('| classifier | forms | named | named right | counted forms that are real (precision) | real forms counted (recall) | wrongly counted |\n|---|---|---|---|---|---|---|');
console.log(line('BEFORE (master rules; unnamed counts)', res.old!));
console.log(line('AFTER (platform word + rules + trained bits; only Contact/Lead/Sign-up count)', res.new!));
console.log(line('AFTER without the platform word (bits must do it alone)', res.newNoPlatform!));
console.log(line('VARIANT tree before rules', res.treeFirst!));
console.log('\nBy platform (named right: before → after):');
for (const [s, x] of Object.entries(bySrc).sort()) console.log(`  ${s.padEnd(12)} n=${String(x.old!.n).padStart(5)}  ${pct(x.old!.right, x.old!.n)} → ${pct(x.new!.right, x.new!.n)}  (no platform word ${pct(x.newNoPlatform!.right, x.newNoPlatform!.n)}; tree first ${pct(x.treeFirst!.right, x.treeFirst!.n)}); wrongly counted ${x.old!.fp} → ${x.new!.fp}`);
