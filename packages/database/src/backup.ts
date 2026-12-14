import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { migrations } from './migrations';

export const BACKUP_FORMAT = 1;
const DATABASE_FILE = 'agentmemory.db';
const MANIFEST_FILE = 'manifest.json';
const TABLES = [
  'projects', 'memories', 'tasks', 'decisions', 'agents', 'agent_permissions',
  'checkpoints', 'handovers', 'embedding_indexes', 'embedding_items', 'embedding_jobs',
] as const;

export interface BackupCounts {
  projects: number;
  memories: number;
  tasks: number;
  decisions: number;
  checkpoints: number;
  handovers: number;
  agents: number;
  embeddingIndexes: number;
  vectors: number;
}

export interface BackupManifest {
  format: number;
  applicationVersion: string;
  createdAt: string;
  database: string;
  bytes: number;
  sha256: string;
  schemaVersion: number;
  sqliteVersion: string;
  vecVersion: string;
  counts: BackupCounts;
}

export interface BackupInspection {
  manifest: BackupManifest;
  file: string;
}

export interface RestoreResult {
  restored: true;
  backup: string;
  database: string;
  previousDatabase: string | null;
  replacedAt: string;
}

const latestSchema = () => Math.max(...migrations.map((migration) => migration.version));

export function backupDatabaseFile(dataDir: string): string {
  return join(resolve(dataDir), DATABASE_FILE);
}

/** Reads the database without running migrations or writing anything. */
function inspect(file: string) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    sqliteVec.load(db);
    const quick = db.pragma('quick_check', { simple: true });
    if (quick !== 'ok') throw new Error(`Database integrity check failed: ${String(quick)}`);
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all() as { name: string }[])
        .map((row) => row.name),
    );
    for (const table of TABLES) {
      if (!tables.has(table)) throw new Error(`Backup is missing the ${table} table.`);
    }
    const hasVectors = tables.has('vec_768');
    if (!hasVectors) throw new Error('Backup is missing the sqlite-vec vec_768 table.');
    const one = (sql: string) => db.prepare(sql).pluck().get() as number;
    const counts: BackupCounts = {
      projects: one('SELECT count(*) FROM projects WHERE deleted_at IS NULL'),
      memories: one('SELECT count(*) FROM memories WHERE deleted_at IS NULL'),
      tasks: one('SELECT count(*) FROM tasks WHERE deleted_at IS NULL'),
      decisions: one('SELECT count(*) FROM decisions WHERE deleted_at IS NULL'),
      checkpoints: one('SELECT count(*) FROM checkpoints'),
      handovers: one('SELECT count(*) FROM handovers'),
      agents: one('SELECT count(*) FROM agents WHERE revoked_at IS NULL'),
      embeddingIndexes: one('SELECT count(*) FROM embedding_indexes'),
      vectors: one('SELECT count(*) FROM vec_768'),
    };
    const max = db.prepare('SELECT max(version) FROM schema_migrations').pluck().get();
    return {
      schemaVersion: typeof max === 'number' ? max : 0,
      sqliteVersion: db.prepare('SELECT sqlite_version()').pluck().get() as string,
      vecVersion: db.prepare('SELECT vec_version()').pluck().get() as string,
      counts,
    };
  } finally {
    db.close();
  }
}

const sha256File = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/**
 * Copies a live database with SQLite's online backup API. The result is a
 * transactionally consistent file, including WAL content, vectors and index
 * metadata. The source database is never modified.
 */
export async function createBackup(dataDir: string, outDir?: string): Promise<BackupInspection> {
  const source = backupDatabaseFile(dataDir);
  if (!existsSync(source)) throw new Error(`No database at ${source}`);
  const target = resolve(outDir ?? join(dataDir, 'backups', `agentmemory-${stamp()}`));
  if (existsSync(join(target, DATABASE_FILE))) {
    throw new Error(`A backup already exists at ${target}. Choose an empty folder.`);
  }
  mkdirSync(target, { recursive: true });
  const file = join(target, DATABASE_FILE);
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    await db.backup(file);
  } finally {
    db.close();
  }
  const info = inspect(file);
  if (info.schemaVersion > latestSchema()) {
    rmSync(target, { recursive: true, force: true });
    throw new Error(`The database schema ${info.schemaVersion} is newer than this AgentMemory supports.`);
  }
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    applicationVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    database: DATABASE_FILE,
    bytes: statSync(file).size,
    sha256: sha256File(file),
    ...info,
  };
  writeFileSync(join(target, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { manifest, file };
}

export async function validateBackup(dir: string): Promise<BackupInspection> {
  const folder = resolve(dir);
  const manifestFile = join(folder, MANIFEST_FILE);
  if (!existsSync(manifestFile)) throw new Error(`No ${MANIFEST_FILE} in ${folder}`);
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as BackupManifest;
  } catch {
    throw new Error('The backup manifest is not valid JSON.');
  }
  if (manifest.format !== BACKUP_FORMAT) throw new Error(`Unsupported backup format ${String(manifest.format)}.`);
  if (manifest.database !== DATABASE_FILE) throw new Error('The backup manifest names an unexpected database file.');
  const file = join(folder, DATABASE_FILE);
  if (!existsSync(file)) throw new Error(`The backup database is missing from ${folder}`);
  if (statSync(file).size !== manifest.bytes) throw new Error('The backup database size does not match the manifest.');
  if (sha256File(file) !== manifest.sha256) throw new Error('The backup database checksum does not match the manifest.');
  const info = inspect(file);
  if (info.schemaVersion > latestSchema()) {
    throw new Error(`The backup schema ${info.schemaVersion} is newer than this AgentMemory supports.`);
  }
  for (const key of Object.keys(info.counts) as (keyof BackupCounts)[]) {
    if (info.counts[key] !== manifest.counts[key]) {
      throw new Error(`The backup row count for ${key} does not match the manifest.`);
    }
  }
  return { manifest, file };
}

/**
 * Replaces a stopped backend's database with a validated backup. The previous
 * database is kept next to it as agentmemory.pre-restore-<time>.db.
 */
export async function restoreBackup(dir: string, dataDir: string): Promise<RestoreResult> {
  const { file } = await validateBackup(dir);
  const targetDir = resolve(dataDir);
  mkdirSync(targetDir, { recursive: true });
  const target = join(targetDir, DATABASE_FILE);
  const previous = existsSync(target) ? join(targetDir, `agentmemory.pre-restore-${stamp()}.db`) : null;
  if (previous) renameSync(target, previous);
  for (const suffix of ['-wal', '-shm']) rmSync(`${target}${suffix}`, { force: true });
  const temp = `${target}.${process.pid}.restore`;
  try {
    copyFileSync(file, temp);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  const replacedAt = new Date().toISOString();
  writeFileSync(join(targetDir, 'restore.json'), `${JSON.stringify({
    restoredFrom: file, replacedAt, previousDatabase: previous,
  }, null, 2)}\n`, { mode: 0o600 });
  return { restored: true, backup: file, database: target, previousDatabase: previous, replacedAt };
}
