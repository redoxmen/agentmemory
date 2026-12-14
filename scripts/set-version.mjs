// Sets one version in all package metadata and the displayed application version.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: node scripts/set-version.mjs 1.0.0');
  process.exit(1);
}

const read = (p) => readFileSync(p, 'utf8');
const write = (p, s) => writeFileSync(p, s);

const packages = ['package.json'];
for (const dir of ['packages', 'apps']) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name, 'package.json');
    try { if (statSync(p).isFile()) packages.push(p); } catch {}
  }
}
for (const file of packages) {
  let text = read(file);
  text = text.replace(/("version":\s*)"\d+\.\d+\.\d+"/, `$1"${version}"`);
  text = text.replace(/("@agentmemory\/[a-z-]+":\s*)"\d+\.\d+\.\d+"/g, `$1"${version}"`);
  write(file, text);
}

const edits = [
  ['apps/dashboard/src-tauri/tauri.conf.json', /("version":\s*)"\d+\.\d+\.\d+"/, `$1"${version}"`],
  ['apps/dashboard/src-tauri/Cargo.toml', /(^version = ")\d+\.\d+\.\d+"/m, `$1${version}"`],
  ['apps/backend/src/server.ts', /export const VERSION = '\d+\.\d+\.\d+'/, `export const VERSION = '${version}'`],
  ['apps/bridge/src/backend.ts', /export const VERSION = '\d+\.\d+\.\d+'/, `export const VERSION = '${version}'`],
  ['packages/database/src/backup.ts', /applicationVersion: '\d+\.\d+\.\d+'/, `applicationVersion: '${version}'`],
  ['apps/dashboard/src/pages/Settings.tsx', /(<dt>Dashboard version<\/dt><dd>)\d+\.\d+\.\d+(<\/dd>)/, `$1${version}$2`],
  ['apps/dashboard/src/components/Sidebar.tsx', /(\?\? ')\d+\.\d+\.\d+(')/, `$1${version}$2`],
];
for (const [file, pattern, replacement] of edits) {
  const text = read(file);
  if (!pattern.test(text)) { console.error(`No version match in ${file}`); process.exit(1); }
  write(file, text.replace(pattern, replacement));
}
console.log(`Version set to ${version}`);
