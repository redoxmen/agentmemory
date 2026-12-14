import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBackend } from '../apps/backend/src';
import { closeDatabase, createBackup, openDatabase, restoreBackup, validateBackup } from '../packages/database/src';

let root: string;
let data: string;
let backupDir: string;
let restored: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'am p8 '));
  data = join(root, 'data');
  backupDir = join(root, 'backup');
  restored = join(root, 'restored');
});

afterEach(async () => {
  for (const backend of running.splice(0)) await backend.stop('test end').catch(() => {});
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function call(port: number, path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = request({
      host: '127.0.0.1', port, path, method: o.method ?? 'GET', agent: false,
      headers: {
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(payload ? { 'content-type': 'application/json' } : {}),
      },
    }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

describe('Phase 8 backup and restore', () => {
  it('backs up a live database with vectors, validates it, and restores into a separate folder', async () => {
    const backend = await startBackend({ dataDir: data, port: 0, mcpPort: 0, embeddings: false });
    running.push(backend);
    const token = backend.adminToken;
    const project = (await call(backend.port, '/api/v1/projects', {
      method: 'POST', token, body: { name: 'Backup project' },
    })).body;
    const memory = (await call(backend.port, `/api/v1/projects/${project.id}/memories`, {
      method: 'POST', token,
      body: { category: 'discovery', content: 'A memory that must survive a restore.' },
    })).body;
    const checkpoint = (await call(backend.port, `/api/v1/projects/${project.id}/checkpoints`, {
      method: 'POST', token,
      body: {
        title: 'Backup checkpoint', summary: 'State saved before the backup test.',
        nextAction: 'Restore this checkpoint',
      },
    })).body;
    const agent = (await call(backend.port, '/api/v1/agents', {
      method: 'POST', token,
      body: { name: 'Backup agent', permissions: [{ projectId: project.id, permission: 'read' }] },
    })).body;

    // Embedding metadata and a vector row are part of the database and must survive.
    const live = openDatabase(join(data, 'agentmemory.db'));
    try {
      live.prepare(`INSERT INTO embedding_indexes (id, identity, provider, runtime_version, model,
          model_digest, dimension, document_prefix, query_prefix, normalized, distance_metric,
          status, created_at, activated_at)
        VALUES ('idx-backup', 'backup-identity', 'test', '1', 'test-model', 'digest', 768, '', '', 1,
          'cosine', 'active', ?, ?)`).run(new Date().toISOString(), new Date().toISOString());
      live.prepare('INSERT INTO vec_768(embedding, index_id) VALUES (?, ?)')
        .run(Buffer.from(new Float32Array(768).fill(0.5).buffer), 'idx-backup');
    } finally {
      closeDatabase(live);
    }

    const created = await createBackup(data, backupDir);
    expect(created.manifest.counts).toMatchObject({
      projects: 1, memories: 1, checkpoints: 1, handovers: 0, agents: 1,
      embeddingIndexes: 1, vectors: 1,
    });
    expect(created.manifest.bytes).toBeGreaterThan(0);
    expect(existsSync(join(backupDir, 'manifest.json'))).toBe(true);

    const validated = await validateBackup(backupDir);
    expect(validated.manifest.sha256).toBe(created.manifest.sha256);
    expect(validated.file).toBe(join(backupDir, 'agentmemory.db'));

    // Change the live database after the backup. The restored copy must not have this row.
    await call(backend.port, `/api/v1/projects/${project.id}/memories`, {
      method: 'POST', token, body: { category: 'discovery', content: 'Written after the backup.' },
    });

    const result = await restoreBackup(backupDir, restored);
    expect(result.restored).toBe(true);
    expect(result.previousDatabase).toBeNull();

    const copy = openDatabase(join(restored, 'agentmemory.db'));
    try {
      const contents = copy.prepare('SELECT content FROM memories WHERE deleted_at IS NULL ORDER BY content')
        .pluck().all() as string[];
      expect(contents).toEqual(['A memory that must survive a restore.']);
      expect(copy.prepare('SELECT title FROM checkpoints').pluck().get()).toBe('Backup checkpoint');
      expect(copy.prepare('SELECT count(*) FROM vec_768').pluck().get()).toBe(1);
      expect(copy.prepare('SELECT model FROM embedding_indexes').pluck().get()).toBe('test-model');
      expect(copy.prepare('SELECT count(*) FROM agents WHERE revoked_at IS NULL').pluck().get()).toBe(1);
      expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
    } finally {
      closeDatabase(copy);
    }

    // The original database and the credential file are untouched.
    const original = openDatabase(join(data, 'agentmemory.db'));
    try {
      expect(original.prepare('SELECT count(*) FROM memories WHERE deleted_at IS NULL').pluck().get()).toBe(2);
    } finally {
      closeDatabase(original);
    }
    expect(JSON.parse(readFileSync(join(data, `credentials/${agent.agent.id}.json`), 'utf8')).token)
      .toBe(agent.token);
    expect(JSON.parse(readFileSync(join(data, 'runtime.json'), 'utf8')).port).toBe(backend.port);
    expect(memory.id).toBeTruthy();
  }, 60_000);

  it('keeps the previous database when restoring over an existing data folder', async () => {
    mkdirSync(data, { recursive: true });
    await createBackup(data, backupDir).catch(() => null);
    // Create a minimal valid source database through the normal migration path.
    const source = openDatabase(join(data, 'agentmemory.db'));
    try {
      source.prepare(`INSERT INTO projects (id, name, description, tech_stack, created_at, updated_at)
        VALUES ('p1', 'First', '', '[]', ?, ?)`).run(new Date().toISOString(), new Date().toISOString());
    } finally {
      closeDatabase(source);
    }
    await createBackup(data, backupDir);

    const current = openDatabase(join(data, 'agentmemory.db'));
    try {
      current.prepare(`INSERT INTO projects (id, name, description, tech_stack, created_at, updated_at)
        VALUES ('p2', 'Second', '', '[]', ?, ?)`).run(new Date().toISOString(), new Date().toISOString());
    } finally {
      closeDatabase(current);
    }

    const result = await restoreBackup(backupDir, data);
    expect(result.previousDatabase).toBeTruthy();
    const previous = openDatabase(result.previousDatabase!);
    try {
      expect(previous.prepare('SELECT count(*) FROM projects').pluck().get()).toBe(2);
    } finally {
      closeDatabase(previous);
    }
    const now = openDatabase(join(data, 'agentmemory.db'));
    try {
      expect(now.prepare('SELECT count(*) FROM projects').pluck().get()).toBe(1);
    } finally {
      closeDatabase(now);
    }
  });

  it('rejects a changed database file and a missing manifest', async () => {
    mkdirSync(data, { recursive: true });
    const db = openDatabase(join(data, 'agentmemory.db'));
    closeDatabase(db);
    await createBackup(data, backupDir);
    appendFileSync(join(backupDir, 'agentmemory.db'), 'tamper');
    await expect(validateBackup(backupDir)).rejects.toThrow(/size|checksum/);

    rmSync(backupDir, { recursive: true, force: true });
    mkdirSync(backupDir, { recursive: true });
    await expect(validateBackup(backupDir)).rejects.toThrow(/manifest/i);
  });
});
