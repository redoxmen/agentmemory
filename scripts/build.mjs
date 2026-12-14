import { rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist/js', { recursive: true, force: true });
await build({
  entryPoints: {
    backend: 'apps/backend/src/main.ts',
    bridge: 'apps/bridge/src/main.ts',
    maintenance: 'apps/backend/src/maintenance.ts',
    selftest: 'apps/backend/src/selftest.ts',
  },
  outdir: 'dist/js',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['better-sqlite3', 'sqlite-vec'],
  logLevel: 'info',
});
