import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBackup, restoreBackup, validateBackup } from '@agentmemory/database';
import { loadConfig } from './files';

const usage = `AgentMemory maintenance

  node app\\maintenance.cjs backup [--data-dir <dir>] [--out <empty folder>]
  node app\\maintenance.cjs validate <backup folder>
  node app\\maintenance.cjs restore <backup folder> [--data-dir <dir>] --confirm

backup uses SQLite's online backup API, so the backend may stay running.
validate checks the manifest, SHA-256, SQLite integrity, schema and row counts.
restore requires a stopped backend and keeps the previous database as
agentmemory.pre-restore-<time>.db. It never deletes credentials or the admin token.
`;

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function backendRunning(dataDir: string): Promise<boolean> {
  try {
    const runtime = JSON.parse(readFileSync(join(dataDir, 'runtime.json'), 'utf8')) as { port?: unknown };
    if (typeof runtime.port !== 'number') return false;
    const response = await fetch(`http://127.0.0.1:${runtime.port}/api/v1/health`, {
      signal: AbortSignal.timeout(800),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage);
    return;
  }
  const command = args[0];
  const config = loadConfig();
  const dataDir = flag(args, '--data-dir') ?? config.dataDir;

  if (command === 'backup') {
    const result = await createBackup(dataDir, flag(args, '--out'));
    process.stdout.write(`Backup created: ${result.file}\n`);
    process.stdout.write(`${JSON.stringify(result.manifest.counts)}\n`);
    return;
  }

  if (command === 'validate') {
    const folder = args[1];
    if (!folder) throw new Error('Give the backup folder to validate.');
    const result = await validateBackup(folder);
    process.stdout.write(`Backup is valid: ${result.file}\n`);
    process.stdout.write(`Schema ${result.manifest.schemaVersion}; ${JSON.stringify(result.manifest.counts)}\n`);
    return;
  }

  if (command === 'restore') {
    const folder = args[1];
    if (!folder) throw new Error('Give the backup folder to restore.');
    if (!args.includes('--confirm')) throw new Error('Add --confirm to replace the database. The previous file is kept.');
    if (await backendRunning(dataDir)) {
      throw new Error('The backend is running. Stop it from the dashboard or with POST /api/v1/admin/shutdown, then retry.');
    }
    const result = await restoreBackup(folder, dataDir);
    process.stdout.write(`Database restored from ${result.backup}\n`);
    if (result.previousDatabase) process.stdout.write(`Previous database kept at ${result.previousDatabase}\n`);
    return;
  }

  throw new Error(`Unknown command "${command}".\n\n${usage}`);
}

main().catch((error: Error) => {
  process.stderr.write(`agentmemory-maintenance: ${error.message}\n`);
  process.exitCode = 1;
});
