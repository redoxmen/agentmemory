// Copies the bundled JavaScript and native packages into <out>/app.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const [out, platform = 'win32', arch = 'x64'] = process.argv.slice(2);
if (!out) throw new Error('Usage: node scripts/assemble.mjs <out> [platform] [arch]');
const modules = join(out, 'app', 'node_modules');
rmSync(join(out, 'app'), { recursive: true, force: true });
mkdirSync(modules, { recursive: true });
cpSync('dist/js', join(out, 'app'), { recursive: true });

const require = createRequire(join(process.cwd(), 'packages/database/package.json'));
const locate = (name) => {
  for (const base of require.resolve.paths(name) ?? []) {
    if (existsSync(join(base, name, 'package.json'))) return join(base, name);
  }
  throw new Error(`${name} is not installed. Run npm ci on a ${platform}-${arch} machine.`);
};
const copy = (name, entries) => {
  const from = locate(name);
  for (const entry of ['package.json', ...entries]) {
    const target = join(modules, name, entry);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(from, entry), target, { recursive: true });
  }
  const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
  console.log(`  ${name}@${version}`);
};

const vecPackage = `sqlite-vec-${platform === 'win32' ? 'windows' : platform}-${arch}`;
const vecFile = `vec0.${platform === 'win32' ? 'dll' : platform === 'darwin' ? 'dylib' : 'so'}`;
copy('better-sqlite3', ['lib', `prebuilds/${platform}-${arch}.node`]);
copy('sqlite-vec', ['index.cjs']);
copy(vecPackage, [vecFile]);
