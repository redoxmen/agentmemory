import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBackend } from '../apps/backend/src';
import { DecisionService, MemoryService, ProjectService, TaskService } from '../packages/core/src';
import { closeDatabase, databaseInfo, migrations, openDatabase, type Db } from '../packages/database/src';

let dir: string;
let db: Db;
let projects: ProjectService;
let memories: MemoryService;
let tasks: TaskService;
let decisions: DecisionService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am p2 '));
  db = openDatabase(join(dir, 'a.db'));
  projects = new ProjectService(db);
  memories = new MemoryService(db, projects);
  tasks = new TaskService(db, projects);
  decisions = new DecisionService(db, projects);
});
afterEach(() => {
  closeDatabase(db);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('migration 2', () => {
  it('upgrades a version 1 database and indexes the memories already in it', () => {
    const old = join(dir, 'old.db');
    const now = new Date().toISOString();
    const v1 = openDatabase(old, [migrations[0]!]);
    v1.prepare(`INSERT INTO projects (id, name, description, folder_path, tech_stack, created_at, updated_at)
      VALUES ('p1', 'Legacy', '', NULL, '[]', ?, ?)`).run(now, now);
    v1.prepare(`INSERT INTO memories (id, project_id, category, content, importance, source_type,
      source_ref, status, created_at, updated_at)
      VALUES ('m1', 'p1', 'discovery', 'legacy words about sqlite', 3, 'manual_entry', NULL, 'active', ?, ?)`)
      .run(now, now);
    closeDatabase(v1);

    const upgraded = openDatabase(old);
    expect(databaseInfo(upgraded).schemaVersion).toBe(5);
    const service = new MemoryService(upgraded, new ProjectService(upgraded));
    expect(service.search('p1', { q: 'sqlite' }).results.map((r) => r.id)).toEqual(['m1']);
    expect(databaseInfo(upgraded)).toMatchObject({ tasks: 0, decisions: 0 });
    closeDatabase(upgraded);
  });
});

describe('memories', () => {
  it('edits the words but never the provenance', () => {
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'first wording' });
    const updated = memories.update(m.id, { content: 'second wording', importance: 5 });
    expect(updated).toMatchObject({ content: 'second wording', importance: 5, sourceType: 'manual_entry' });
    expect(memories.get(m.id).status).toBe('active');
    expect(() => memories.update(m.id, { sourceType: 'user_instruction' } as never)).toThrow();
    expect(() => memories.update(m.id, {})).toThrow();
    expect(() => memories.update('missing', { content: 'x' })).toThrow(/not found/);
    expect(memories.search(p.id, { q: 'second' }).results.map((r) => r.id)).toEqual([m.id]);
    expect(memories.search(p.id, { q: 'first' }).count).toBe(0);
  });

  it('supersedes a memory and keeps the link both ways', () => {
    const p = projects.create({ name: 'Alpha' });
    const old = memories.saveManual(p.id, { category: 'technical_decision', content: 'Use REST for the API' });
    const { previous, replacement } =
      memories.supersede(old.id, { category: 'technical_decision', content: 'Use tRPC for the API' });

    expect(previous).toMatchObject({ status: 'superseded', supersededBy: replacement.id });
    expect(memories.get(old.id)).toMatchObject({ status: 'superseded', supersededBy: replacement.id });
    expect(memories.get(replacement.id)).toMatchObject({ status: 'active', supersededBy: null });
    expect(memories.list(p.id, { status: 'superseded' }).map((m) => m.id)).toEqual([old.id]);
    expect(memories.list(p.id, {}).map((m) => m.id)).toEqual([replacement.id, old.id]);

    expect(() => memories.update(old.id, { content: 'x' })).toThrow(/replaced/);
    expect(() => memories.supersede(old.id, { category: 'discovery', content: 'x' })).toThrow(/already/);
    expect(memories.search(p.id, { q: 'tRPC' }).results.map((r) => r.id)).toEqual([replacement.id]);
    expect(memories.search(p.id, { q: 'REST' }).count).toBe(0);
    expect(memories.search(p.id, { q: 'REST', includeInactive: 'true' }).results.map((r) => r.id))
      .toEqual([old.id]);
  });

  it('hides a deleted memory from lists, reads and search', () => {
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'bug_fix', content: 'Fixed the crash in login' });
    memories.delete(m.id);
    expect(memories.list(p.id, {})).toHaveLength(0);
    expect(() => memories.get(m.id)).toThrow(/not found/);
    expect(memories.search(p.id, { q: 'crash' }).count).toBe(0);
    expect(() => memories.delete(m.id)).toThrow(/not found/);
    expect(db.prepare('SELECT count(*) FROM memories_fts WHERE memory_id = ?').pluck().get(m.id)).toBe(0);
    expect(db.prepare('SELECT count(*) FROM memories').pluck().get()).toBe(1);
  });

  it('refuses memories that belong to a deleted project', () => {
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'gone soon' });
    projects.delete(p.id);
    expect(() => memories.get(m.id)).toThrow(/not found/);
    expect(memories.search(null, { q: 'gone' }).count).toBe(0);
  });
});

describe('keyword search', () => {
  it('searches with words, prefixes, category filters and project limits', () => {
    const a = projects.create({ name: 'Alpha' });
    const b = projects.create({ name: 'Beta' });
    memories.saveManual(a.id, { category: 'architecture', content: 'The database uses SQLite with WAL mode' });
    memories.saveManual(a.id, { category: 'bug_fix', content: 'SQLite write locks timed out' });
    memories.saveManual(b.id, { category: 'architecture', content: 'Postgres database' });

    expect(memories.search(a.id, { q: 'sqlite' }).count).toBe(2);
    expect(memories.search(a.id, { q: 'sqlite' }).results.every((r) => r.projectId === a.id)).toBe(true);
    expect(memories.search(a.id, { q: 'sqli' }).count).toBe(2);
    expect(memories.search(a.id, { q: 'sqlite', category: 'bug_fix' }).count).toBe(1);
    expect(memories.search(null, { q: 'database' }).count).toBe(2);
    expect(memories.search(a.id, { q: 'sqlite OR postgres' }).count).toBe(0);
    // Punctuation is dropped and each word is required, so the SQL text is only words.
    expect(memories.search(a.id, { q: 'sqlite; DROP TABLE memories' }).count).toBe(0);
    expect(db.prepare('SELECT count(*) FROM memories').pluck().get()).toBe(3);
    expect(() => memories.search(a.id, { q: '"*()-' })).toThrow(/letter or number/);
    expect(() => memories.search(a.id, { q: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone' }))
      .toThrow(/20 words/);
    expect(() => memories.search('missing', { q: 'sqlite' })).toThrow(/not found/);
  });

  it('keeps the index in step with edits', () => {
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'alpha beta' });
    expect(memories.search(p.id, { q: 'beta' }).count).toBe(1);
    memories.update(m.id, { content: 'gamma delta' });
    expect(memories.search(p.id, { q: 'beta' }).count).toBe(0);
    expect(memories.search(p.id, { q: 'gamma' }).count).toBe(1);
    expect(memories.search(p.id, { q: 'gamma' }).results[0]?.score).toBeLessThan(0);
  });
});

describe('tasks', () => {
  it('manages the task life cycle', () => {
    const p = projects.create({ name: 'Alpha' });
    const t = tasks.create(p.id, { title: 'Write tests' });
    expect(t).toMatchObject({ status: 'todo', priority: 3, completedAt: null, description: '' });

    const done = tasks.update(t.id, { status: 'done' });
    expect(done.status).toBe('done');
    expect(done.completedAt).not.toBeNull();
    expect(tasks.update(t.id, { status: 'in_progress' }).completedAt).toBeNull();
    expect(tasks.update(t.id, { title: 'Write more tests', priority: 1, description: 'all of them' }))
      .toMatchObject({ title: 'Write more tests', priority: 1, description: 'all of them' });

    expect(tasks.list(p.id, { status: 'in_progress' })).toHaveLength(1);
    expect(tasks.list(p.id, {})).toHaveLength(1);
    expect(tasks.list(p.id, { status: 'done' })).toHaveLength(0);
    expect(() => tasks.create(p.id, { title: 'x', status: 'nope' } as never)).toThrow();
    expect(() => tasks.create(p.id, { title: '' })).toThrow();
    expect(() => tasks.create('missing', { title: 'x' })).toThrow(/not found/);
    expect(() => tasks.update(t.id, {})).toThrow();

    tasks.delete(t.id);
    expect(() => tasks.get(t.id)).toThrow(/not found/);
    expect(tasks.list(p.id, {})).toHaveLength(0);
  });
});

describe('decisions', () => {
  it('keeps a superseding history in order', () => {
    const p = projects.create({ name: 'Alpha' });
    const d1 = decisions.create(p.id, { title: 'Storage', decision: 'Use SQLite', reason: 'local first' });
    const { previous, replacement: d2 } =
      decisions.supersede(d1.id, { decision: 'Use SQLite with FTS5', reason: 'search needed' });
    expect(previous).toMatchObject({ status: 'superseded', supersededBy: d2.id });
    expect(d2).toMatchObject({ title: 'Storage', status: 'active', supersededBy: null });

    const d3 = decisions.supersede(d2.id, {
      title: 'Storage engine', decision: 'Use SQLite with FTS5 and vectors', reason: 'hybrid search',
    }).replacement;

    expect(decisions.history(d1.id).map((d) => d.id)).toEqual([d1.id, d2.id, d3.id]);
    expect(decisions.history(d2.id).map((d) => d.id)).toEqual([d1.id, d2.id, d3.id]);
    expect(decisions.history(d3.id).map((d) => d.id)).toEqual([d1.id, d2.id, d3.id]);
    expect(decisions.list(p.id, { status: 'active' }).map((d) => d.id)).toEqual([d3.id]);
    expect(decisions.list(p.id, { status: 'superseded' })).toHaveLength(2);

    expect(() => decisions.update(d1.id, { reason: 'x' })).toThrow(/active/);
    expect(() => decisions.supersede(d1.id, { decision: 'x' })).toThrow(/active/);
    expect(decisions.update(d3.id, { reason: 'updated reason' }).reason).toBe('updated reason');

    decisions.delete(d3.id);
    expect(() => decisions.get(d3.id)).toThrow(/not found/);
    expect(decisions.history(d1.id).map((d) => d.id)).toEqual([d1.id, d2.id]);
  });

  it('refuses a decision on a missing project and bad input', () => {
    const p = projects.create({ name: 'Alpha' });
    expect(() => decisions.create('missing', { title: 'x', decision: 'y' })).toThrow(/not found/);
    expect(() => decisions.create(p.id, { title: '', decision: 'y' })).toThrow();
    expect(() => decisions.create(p.id, { title: 'x', decision: '' })).toThrow();
    expect(() => decisions.create(p.id, { title: 'x', decision: 'y', status: 'active' } as never)).toThrow();
  });
});

describe('local API', () => {
  let apiDir: string;
  const running: { stop: (reason: string) => Promise<void> }[] = [];
  beforeEach(() => (apiDir = mkdtempSync(join(tmpdir(), 'am p2 api '))));
  afterEach(async () => {
    for (const b of running.splice(0)) await b.stop('test end');
    rmSync(apiDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  async function start() {
    const backend = await startBackend({ dataDir: apiDir, port: 0, embeddings: false });
    running.push(backend);
    return backend;
  }
  function call(port: number, path: string, o: {
    method?: string; token?: string; body?: unknown;
  } = {}) {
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
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  it('serves the memory life cycle, search, tasks and decisions', async () => {
    const { port, adminToken: token } = await start();
    expect((await call(port, '/api/v1/projects')).status).toBe(401);

    const project = await call(port, '/api/v1/projects', { method: 'POST', token, body: { name: 'Api' } });
    expect(project.status).toBe(201);
    const base = `/api/v1/projects/${project.body.id}`;

    const created = await call(port, `${base}/memories`, {
      method: 'POST', token, body: { category: 'architecture', content: 'Routes stay on localhost' },
    });
    expect(created.status).toBe(201);
    expect((await call(port, `/api/v1/memories/${created.body.id}`, { token })).body.content)
      .toBe('Routes stay on localhost');

    const changed = await call(port, `/api/v1/memories/${created.body.id}`, {
      method: 'PATCH', token, body: { importance: 5, content: 'Routes stay on 127.0.0.1' },
    });
    expect(changed.body).toMatchObject({ importance: 5, sourceType: 'manual_entry' });

    const superseded = await call(port, `/api/v1/memories/${created.body.id}/supersede`, {
      method: 'POST', token, body: { category: 'architecture', content: 'Routes stay on 127.0.0.1 only' },
    });
    expect(superseded.status).toBe(201);
    expect(superseded.body.previous.status).toBe('superseded');
    expect((await call(port, `${base}/memories?status=superseded`, { token })).body).toHaveLength(1);
    expect((await call(port, `/api/v1/memories/${created.body.id}`, {
      method: 'PATCH', token, body: { content: 'x' },
    })).status).toBe(400);

    const found = await call(port, `${base}/search?q=127.0.0.1`, { token });
    expect(found.status).toBe(200);
    expect(found.body.count).toBe(1);
    expect((await call(port, `${base}/search?q=127.0.0.1&includeInactive=true`, { token })).body.count).toBe(2);
    expect((await call(port, '/api/v1/search?q=localhost', { token })).body.count).toBe(0);
    expect((await call(port, '/api/v1/search?q=127.0.0.1&includeInactive=true', { token })).body.count).toBe(2);
    expect((await call(port, `${base}/search?q=%22)(`, { token })).status).toBe(400);
    expect((await call(port, `${base}/search`, { token })).status).toBe(400);

    const task = await call(port, `${base}/tasks`, {
      method: 'POST', token, body: { title: 'Ship Phase 2', priority: 1 },
    });
    expect(task.status).toBe(201);
    expect((await call(port, `/api/v1/tasks/${task.body.id}`, {
      method: 'PATCH', token, body: { status: 'done' },
    })).body.completedAt).toBeTruthy();
    expect((await call(port, `/api/v1/tasks/${task.body.id}`, { method: 'DELETE', token })).status).toBe(400);
    expect((await call(port, `/api/v1/tasks/${task.body.id}?confirm=true`, { method: 'DELETE', token })).status).toBe(204);
    expect((await call(port, `${base}/tasks`, { token })).body).toHaveLength(0);

    const decision = await call(port, `${base}/decisions`, {
      method: 'POST', token, body: { title: 'Search', decision: 'Use FTS5', reason: 'no model needed' },
    });
    expect(decision.status).toBe(201);
    const replaced = await call(port, `/api/v1/decisions/${decision.body.id}/supersede`, {
      method: 'POST', token, body: { decision: 'Use FTS5 first, vectors later' },
    });
    expect(replaced.body.previous.status).toBe('superseded');
    const history = await call(port, `/api/v1/decisions/${decision.body.id}/history`, { token });
    expect(history.body.map((d: { id: string }) => d.id)).toEqual([decision.body.id, replaced.body.replacement.id]);
    expect((await call(port, `/api/v1/decisions/${decision.body.id}`, {
      method: 'PATCH', token, body: { reason: 'x' },
    })).status).toBe(409);
    expect((await call(port, `/api/v1/memories/missing`, { token })).status).toBe(404);
    expect((await call(port, `/api/v1/decisions/${decision.body.id}?confirm=true`, { method: 'DELETE', token })).status)
      .toBe(204);
  });

  it('reports the new counts and schema version', async () => {
    const { port, adminToken: token } = await start();
    const info = (await call(port, '/api/v1/status', { token })).body.database;
    expect(info).toMatchObject({ schemaVersion: 5, tasks: 0, decisions: 0, memories: 0 });
  });
});
