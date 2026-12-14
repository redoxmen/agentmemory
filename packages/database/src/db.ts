import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { migrations as allMigrations, type Migration } from './migrations';

export type Db = Database.Database;

export function openDatabase(file: string, migrations: Migration[] = allMigrations): Db {
  const db = new Database(file);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    sqliteVec.load(db);
    const check = db.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new Error(`Database integrity check failed: ${String(check)}`);
    migrate(db, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function migrate(db: Db, migrations: Migration[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  // IMMEDIATE takes the write lock first. Any failure rolls back every pending migration.
  db.transaction(() => {
    const applied = new Map(
      (db.prepare('SELECT version, checksum FROM schema_migrations').all() as { version: number; checksum: string }[])
        .map((row) => [row.version, row.checksum]),
    );
    const known = new Set(migrations.map((m) => m.version));
    for (const version of applied.keys()) {
      if (!known.has(version)) throw new Error(`Database was created by a newer AgentMemory (migration ${version})`);
    }
    for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
      // Ignore CR so a Windows checkout does not change the checksum.
      const checksum = createHash('sha256').update(m.sql.replace(/\r/g, '')).digest('hex');
      const previous = applied.get(m.version);
      if (previous !== undefined) {
        if (previous !== checksum) throw new Error(`Migration ${m.version} was changed after it was applied`);
        continue;
      }
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?)')
        .run(m.version, m.name, checksum, new Date().toISOString());
    }
  }).immediate();
}

export function databaseInfo(db: Db) {
  const one = (sql: string) => db.prepare(sql).pluck().get();
  return {
    sqliteVersion: one('SELECT sqlite_version()') as string,
    vecVersion: one('SELECT vec_version()') as string,
    schemaVersion: one('SELECT max(version) FROM schema_migrations') as number,
    projects: one('SELECT count(*) FROM projects WHERE deleted_at IS NULL') as number,
    memories: one(`SELECT count(*) FROM memories m JOIN projects p ON p.id = m.project_id
                   WHERE p.deleted_at IS NULL AND m.deleted_at IS NULL`) as number,
    tasks: one(`SELECT count(*) FROM tasks t JOIN projects p ON p.id = t.project_id
                WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL`) as number,
    decisions: one(`SELECT count(*) FROM decisions d JOIN projects p ON p.id = d.project_id
                    WHERE p.deleted_at IS NULL AND d.deleted_at IS NULL`) as number,
  };
}

export function closeDatabase(db: Db): void {
  if (!db.open) return;
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}
