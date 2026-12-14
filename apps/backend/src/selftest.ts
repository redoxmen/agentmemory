// Proves the native modules load from this folder and SQLite + vectors work.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, databaseInfo, openDatabase } from '@agentmemory/database';

const dir = mkdtempSync(join(tmpdir(), 'am selftest '));
try {
  const db = openDatabase(join(dir, 'test.db'));
  db.exec('CREATE VIRTUAL TABLE temp.v USING vec0(e float[4] distance_metric=cosine)');
  const vector = Buffer.from(new Float32Array([1, 0, 0, 0]).buffer);
  db.prepare('INSERT INTO temp.v(rowid, e) VALUES (1, ?)').run(vector);
  const hit = db.prepare('SELECT rowid FROM temp.v WHERE e MATCH ? AND k = 1').pluck().get(vector);
  if (hit !== 1) throw new Error('Vector search returned the wrong result');
  const info = databaseInfo(db);
  closeDatabase(db);
  console.log(JSON.stringify({
    ok: true, execPath: process.execPath, node: process.version, napi: process.versions.napi,
    modules: process.versions.modules, platform: `${process.platform}-${process.arch}`, ...info,
  }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: (error as Error).message }));
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
