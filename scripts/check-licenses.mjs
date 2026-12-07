// Checks the licence of every package that ships with LibrePub (production
// dependencies of all workspaces, from package-lock.json) against an
// allow-list of permissive licences. Exits 1 on anything copyleft or unknown.
//   node scripts/check-licenses.mjs [--all]   (--all also checks dev tools)
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set(['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0', 'OFL-1.1', 'CC0-1.0', 'CC-BY-4.0', 'BlueOak-1.0.0', 'Unlicense', 'Python-2.0', 'PSF-2.0', 'Zlib', 'WTFPL']);
// Weak copyleft, file-level: allowed for unmodified use, listed for review.
const REVIEW = new Set(['MPL-2.0']);
const all = process.argv.includes('--all');

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const rows = [];
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path.startsWith('node_modules/') && !path.includes('/node_modules/')) continue;
  if (info.link) continue;
  if (!all && (info.dev || info.devOptional)) continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 13);
  let license = info.license;
  if (!license && existsSync(join(path, 'package.json'))) {
    const pj = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
    license = pj.license ?? pj.licenses?.map((l) => l.type ?? l).join(' OR ');
  }
  rows.push({ name, version: info.version, license: typeof license === 'string' ? license : JSON.stringify(license ?? null), optional: !!info.optional });
}

/** True when an SPDX expression can be satisfied with allowed licences. */
function ok(expr, set) {
  const e = expr.replace(/[()]/g, ' ').trim();
  if (/ OR /i.test(e)) return e.split(/ OR /i).some((p) => ok(p, set));
  if (/ AND /i.test(e)) return e.split(/ AND /i).every((p) => ok(p, set));
  return set.has(e.trim());
}

const bad = [];
const review = [];
const counts = {};
for (const r of rows) {
  counts[r.license] = (counts[r.license] ?? 0) + 1;
  if (ok(r.license, ALLOWED)) continue;
  if (ok(r.license, new Set([...ALLOWED, ...REVIEW]))) review.push(r);
  else bad.push(r);
}
const unique = new Set(rows.map((r) => r.name));
console.log(`${unique.size} ${all ? '' : 'production '}packages checked.`);
for (const [l, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${l}`);
if (review.length) {
  console.log('\nAllowed, but weak copyleft (use unmodified, keep notices):');
  for (const r of review) console.log(`  ${r.name}@${r.version}  ${r.license}`);
}
if (bad.length) {
  console.log('\nNot allowed or unknown:');
  for (const r of bad) console.log(`  ${r.name}@${r.version}  ${r.license}${r.optional ? '  (optional, platform-specific)' : ''}`);
  process.exit(1);
}
console.log('\nAll licences are permissive.');
