import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryService, ProjectService } from '../packages/core/src';
import { closeDatabase, databaseInfo, migrations, openDatabase } from '../packages/database/src';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am db '));
  file = join(dir, 'a.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('migrations', () => {
  it('runs on an empty database and is safe to run twice', () => {
    closeDatabase(openDatabase(file));
    const db = openDatabase(file);
    expect(databaseInfo(db).schemaVersion).toBe(migrations.length);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    closeDatabase(db);
  });

  it('rolls back a failed migration completely', () => {
    const bad = { version: migrations.length + 1, name: 'bad', sql: 'CREATE TABLE half(x); THIS IS NOT SQL;' };
    expect(() => openDatabase(file, [...migrations, bad])).toThrow();
    const db = openDatabase(file);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined();
    expect(databaseInfo(db).schemaVersion).toBe(migrations.length);
    closeDatabase(db);
  });

  it('refuses a newer database and an edited migration', () => {
    const next = migrations.length + 1;
    closeDatabase(openDatabase(file, [...migrations, { version: next, name: 'x', sql: 'CREATE TABLE x(a)' }]));
    expect(() => openDatabase(file)).toThrow(/newer/);
    expect(() => openDatabase(file, [...migrations, { version: next, name: 'x', sql: 'CREATE TABLE y(a)' }]))
      .toThrow(/changed/);
  });
});

describe('projects and memories', () => {
  it('creates, updates, lists and soft deletes', () => {
    const db = openDatabase(file);
    const projects = new ProjectService(db);
    const p = projects.create({ name: 'Alpha', techStack: ['ts'] });
    expect(() => projects.create({ name: 'alpha' })).toThrow(/already exists/);
    expect(projects.update(p.id, { description: 'new' })).toMatchObject({ name: 'Alpha', techStack: ['ts'] });
    expect(projects.list()).toHaveLength(1);
    projects.delete(p.id);
    expect(projects.list()).toHaveLength(0);
    expect(() => projects.get(p.id)).toThrow(/not found/);
    expect(db.prepare('SELECT count(*) FROM projects').pluck().get()).toBe(1);
    projects.create({ name: 'Alpha' });
    closeDatabase(db);
  });

  it('saves manual memories with server-set provenance', () => {
    const db = openDatabase(file);
    const projects = new ProjectService(db);
    const memories = new MemoryService(db, projects);
    const { id } = projects.create({ name: 'Alpha' });
    expect(() => memories.saveManual(id, { category: 'discovery', content: 'x', sourceType: 'user_instruction' }))
      .toThrow();
    expect(() => memories.saveManual('missing', { category: 'discovery', content: 'x' })).toThrow(/not found/);
    memories.saveManual(id, { category: 'discovery', content: 'first' });
    memories.saveManual(id, { category: 'bug_fix', content: "'; DROP TABLE memories; --" });
    expect(memories.list(id, {}).map((m) => m.sourceType)).toEqual(['manual_entry', 'manual_entry']);
    expect(memories.list(id, { category: 'discovery' })).toHaveLength(1);
    closeDatabase(db);
  });
});
