import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBackend } from '../apps/backend/src';
import { closeDatabase, databaseInfo, migrations, openDatabase } from '../packages/database/src';

let dir: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];

beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am p5 '))));
afterEach(async () => {
  for (const backend of running.splice(0)) await backend.stop('test end');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start(embeddings = false) {
  const backend = await startBackend({ dataDir: dir, port: 0, mcpPort: 0, embeddings });
  running.push(backend);
  return backend;
}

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
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const checkpointBody = (over: Record<string, unknown> = {}) => ({
  title: 'Known state',
  summary: 'The project is in a known, tested state.',
  objective: 'Finish the parser',
  completedWork: ['Parser reads tokens'],
  pendingWork: ['Parser writes output'],
  blockers: ['Waiting for the API key'],
  knownBugs: ['Trailing comma fails'],
  decisions: [{ title: 'Parser', decision: 'Use a recursive descent parser', reason: 'Simple to test' }],
  assumptions: ['The cache is safe to delete'],
  avoidChanges: ['Do not change the database schema'],
  changedFiles: [{ path: 'src/parser.ts', change: 'edited' }],
  tests: [{ name: 'npm test', result: 'passed', notes: '34 tests' }],
  gitRef: 'main@abc1234',
  nextAction: 'Run the tests and fix the trailing comma bug',
  ...over,
});

async function project(backend: Awaited<ReturnType<typeof start>>, name: string) {
  const created = await call(backend.port, '/api/v1/projects', {
    method: 'POST', token: backend.adminToken, body: { name },
  });
  return created.body as { id: string; name: string };
}

async function memory(
  backend: Awaited<ReturnType<typeof start>>, projectId: string,
  body: Record<string, unknown> = { category: 'discovery', content: 'SQLite uses WAL mode.' },
) {
  return (await call(backend.port, `/api/v1/projects/${projectId}/memories`, {
    method: 'POST', token: backend.adminToken, body,
  })).body as { id: string };
}

async function task(backend: Awaited<ReturnType<typeof start>>, projectId: string, title: string, status = 'todo') {
  return (await call(backend.port, `/api/v1/projects/${projectId}/tasks`, {
    method: 'POST', token: backend.adminToken, body: { title, status },
  })).body as { id: string; status: string };
}

describe('checkpoint creation', () => {
  it('validates useful content and never stores a partial checkpoint', async () => {
    const backend = await start();
    const p = await project(backend, 'Checkpoints');
    const m = await memory(backend, p.id);
    const t = await task(backend, p.id, 'Write the parser');
    const base = `/api/v1/projects/${p.id}/checkpoints`;

    expect((await call(backend.port, base, {
      method: 'POST', token: backend.adminToken, body: { title: 'Bad', summary: 'short', nextAction: 'x' },
    })).status).toBe(400);
    expect((await call(backend.port, base, {
      method: 'POST', token: backend.adminToken,
      body: { title: 'Bad', summary: 'A summary that is long enough.' },
    })).status).toBe(400);
    expect((await call(backend.port, base, {
      method: 'POST', token: backend.adminToken,
      body: checkpointBody({ memoryIds: [m.id, 'missing-memory'] }),
    })).status).toBe(400);

    const created = await call(backend.port, base, {
      method: 'POST', token: backend.adminToken,
      body: checkpointBody({ memoryIds: [m.id], taskIds: [t.id] }),
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      projectId: p.id, title: 'Known state', status: 'active', informational: false,
      createdBy: 'owner', createdByAgentId: null,
      memoryIds: [m.id], taskIds: [t.id],
      changedFiles: [{ path: 'src/parser.ts', change: 'edited' }],
      tests: [{ name: 'npm test', result: 'passed', notes: '34 tests' }],
    });

    const informational = await call(backend.port, base, {
      method: 'POST', token: backend.adminToken,
      body: { title: 'Note', summary: 'Only an informational note for later.', informational: true },
    });
    expect(informational.status).toBe(201);
    expect(informational.body.nextAction).toBe('');

    const list = await call(backend.port, base, { token: backend.adminToken });
    expect(list.body).toHaveLength(2);
    expect((await call(backend.port, `/api/v1/projects/${p.id}/checkpoints/latest`, { token: backend.adminToken }))
      .body.id).toBe(informational.body.id);
  });

  it('rejects references from another project', async () => {
    const backend = await start();
    const a = await project(backend, 'One');
    const b = await project(backend, 'Two');
    const foreign = await memory(backend, b.id);
    const created = await call(backend.port, `/api/v1/projects/${a.id}/checkpoints`, {
      method: 'POST', token: backend.adminToken, body: checkpointBody({ memoryIds: [foreign.id] }),
    });
    expect(created.status).toBe(400);
    expect((await call(backend.port, `/api/v1/projects/${a.id}/checkpoints`, { token: backend.adminToken })).body)
      .toHaveLength(0);
  });
});

describe('checkpoint history', () => {
  it('links parents, supersedes atomically, updates and restores', async () => {
    const backend = await start();
    const p = await project(backend, 'History');
    const base = `/api/v1/projects/${p.id}/checkpoints`;
    const first = (await call(backend.port, base, {
      method: 'POST', token: backend.adminToken, body: checkpointBody(),
    })).body;
    const second = (await call(backend.port, base, {
      method: 'POST', token: backend.adminToken, body: checkpointBody({ title: 'Second state' }),
    })).body;
    expect(second.parentCheckpointId).toBe(first.id);
    expect((await call(backend.port, `/api/v1/checkpoints/${first.id}`, { token: backend.adminToken })).body.status)
      .toBe('active');

    const superseded = await call(backend.port, `/api/v1/checkpoints/${first.id}/supersede`, {
      method: 'POST', token: backend.adminToken,
      body: checkpointBody({ title: 'Replacement', summary: 'A replacement checkpoint with more detail.' }),
    });
    expect(superseded.status).toBe(201);
    expect(superseded.body.previous).toMatchObject({ id: first.id, status: 'superseded', supersededBy: superseded.body.replacement.id });
    expect(superseded.body.replacement.parentCheckpointId).toBe(first.id);

    expect((await call(backend.port, `/api/v1/checkpoints/${first.id}`, {
      method: 'PATCH', token: backend.adminToken, body: { title: 'No' },
    })).status).toBe(409);
    const count = (await call(backend.port, base, { token: backend.adminToken })).body.length;
    expect((await call(backend.port, `/api/v1/checkpoints/${first.id}/supersede`, {
      method: 'POST', token: backend.adminToken, body: checkpointBody(),
    })).status).toBe(409);
    expect((await call(backend.port, base, { token: backend.adminToken })).body.length).toBe(count);

    const emptyNext = await call(backend.port, `/api/v1/checkpoints/${superseded.body.replacement.id}`, {
      method: 'PATCH', token: backend.adminToken, body: { nextAction: '' },
    });
    expect(emptyNext.status).toBe(400);
    expect((await call(backend.port, `/api/v1/checkpoints/${superseded.body.replacement.id}`, {
      method: 'PATCH', token: backend.adminToken, body: { title: 'Edited replacement' },
    })).body.title).toBe('Edited replacement');

    const restored = await call(backend.port, `/api/v1/checkpoints/${first.id}/restore`, {
      method: 'POST', token: backend.adminToken,
    });
    expect(restored.body).toMatchObject({ status: 'active', supersededBy: null });
    expect(restored.body.restoredAt).toBeTruthy();
    expect((await call(backend.port, `/api/v1/projects/${p.id}/checkpoints/latest`, { token: backend.adminToken }))
      .body.id).toBe(first.id);

    const compared = await call(
      backend.port, `/api/v1/checkpoints/${second.id}/compare?with=${second.id}`, { token: backend.adminToken },
    );
    expect(compared.body.sections.completedWork).toEqual({ added: [], removed: [] });
    expect(compared.body.fields).toEqual([]);
  });
});

describe('handover', () => {
  it('separates verified facts, agent reports and assumptions, and handles deleted rows', async () => {
    const backend = await start();
    const p = await project(backend, 'Handover');
    const confirmed = await memory(backend, p.id, { category: 'discovery', content: 'SQLite uses WAL mode.' });
    const unconfirmed = await memory(backend, p.id, { category: 'discovery', content: 'The cache is not safe to delete.' });
    await call(backend.port, `/api/v1/memories/${unconfirmed.id}/confirm`, {
      method: 'POST', token: backend.adminToken, body: { confirmed: false },
    });
    const open = await task(backend, p.id, 'Finish the parser', 'in_progress');
    const checkpoint = (await call(backend.port, `/api/v1/projects/${p.id}/checkpoints`, {
      method: 'POST', token: backend.adminToken,
      body: checkpointBody({ memoryIds: [confirmed.id, unconfirmed.id], taskIds: [open.id] }),
    })).body;

    const created = await call(backend.port, `/api/v1/projects/${p.id}/handovers`, {
      method: 'POST', token: backend.adminToken, body: {},
    });
    expect(created.status).toBe(201);
    expect(created.body.document).toMatchObject({ version: 1, checkpointId: checkpoint.id, projectId: p.id });
    expect(created.body.document.verifiedFacts.map((f: { text: string }) => f.text).join('\n'))
      .toContain('SQLite uses WAL mode.');
    expect(created.body.document.agentObservations.map((f: { text: string }) => f.text).join('\n'))
      .toContain('The cache is not safe to delete.');
    expect(created.body.document.assumptions).toEqual([
      { text: 'The cache is safe to delete', source: 'checkpoint', confidence: 'unverified' },
    ]);
    expect(created.body.document.pendingWork.map((f: { text: string }) => f.text))
      .toEqual(expect.arrayContaining(['Parser writes output', 'Finish the parser (in_progress)']));
    expect(created.body.document.inspect.tasks).toEqual([
      { id: open.id, title: 'Finish the parser', status: 'in_progress', priority: 3 },
    ]);
    expect(created.body.document.avoidChanging).toEqual(['Do not change the database schema']);

    await call(backend.port, `/api/v1/memories/${confirmed.id}?confirm=true`, {
      method: 'DELETE', token: backend.adminToken,
    });
    const later = await call(backend.port, `/api/v1/projects/${p.id}/handovers`, {
      method: 'POST', token: backend.adminToken, body: {},
    });
    const text = JSON.stringify(later.body.document);
    expect(text).not.toContain('SQLite uses WAL mode.');
    expect(text).toContain('deleted or is unavailable');

    expect((await call(backend.port, `/api/v1/projects/${p.id}/handovers/latest`, { token: backend.adminToken }))
      .body.id).toBe(later.body.id);
    expect((await call(backend.port, `/api/v1/handovers/${created.body.id}`, { token: backend.adminToken }))
      .body.id).toBe(created.body.id);
  });

  it('refuses a handover when there is no checkpoint', async () => {
    const backend = await start();
    const p = await project(backend, 'Empty');
    expect((await call(backend.port, `/api/v1/projects/${p.id}/handovers`, {
      method: 'POST', token: backend.adminToken, body: {},
    })).status).toBe(404);
  });
});

describe('resume context', () => {
  it('is size limited, uses keyword fallback and lists next steps', async () => {
    const backend = await start();
    const p = await project(backend, 'Resume');
    await memory(backend, p.id, { category: 'bug_fix', content: 'SQLite locked errors come from a missing busy timeout.' });
    for (let i = 0; i < 8; i++) {
      await memory(backend, p.id, { category: 'discovery', content: `SQLite detail number ${i} for the resume test.` });
    }
    await task(backend, p.id, 'Done task', 'done');
    await task(backend, p.id, 'Blocked task', 'blocked');
    await task(backend, p.id, 'Open task', 'todo');
    await call(backend.port, `/api/v1/projects/${p.id}/decisions`, {
      method: 'POST', token: backend.adminToken,
      body: { title: 'Storage', decision: 'Use SQLite', reason: 'One file' },
    });
    const checkpoint = (await call(backend.port, `/api/v1/projects/${p.id}/checkpoints`, {
      method: 'POST', token: backend.adminToken, body: checkpointBody(),
    })).body;

    const resumed = await call(
      backend.port, `/api/v1/projects/${p.id}/resume?q=sqlite&memoryLimit=3&taskLimit=2`, { token: backend.adminToken },
    );
    expect(resumed.status).toBe(200);
    expect(resumed.body.checkpoint.id).toBe(checkpoint.id);
    expect(resumed.body.search).toEqual({ used: true, mode: 'keyword', reason: 'embeddings_disabled' });
    expect(resumed.body.memories.length).toBeLessThanOrEqual(3);
    expect(resumed.body.pendingTasks.length).toBeLessThanOrEqual(2);
    expect(resumed.body.pendingTasks.map((t: { title: string }) => t.title)).not.toContain('Done task');
    expect(resumed.body.nextSteps).toEqual(expect.arrayContaining([
      'Run the tests and fix the trailing comma bug',
      'Resolve blocker: Waiting for the API key',
    ]));
    expect(resumed.body.bugFixes[0].content).toContain('busy timeout');
    expect(JSON.stringify(resumed.body).length).toBeLessThan(200_000);

    const withoutQuery = await call(
      backend.port, `/api/v1/projects/${p.id}/resume?memoryLimit=2&taskLimit=1`, { token: backend.adminToken },
    );
    expect(withoutQuery.body.search.used).toBe(false);
    expect(withoutQuery.body.memories).toHaveLength(2);
    expect(withoutQuery.body.pendingTasks).toHaveLength(1);
    expect(withoutQuery.body.handover.checkpointId).toBe(checkpoint.id);
  });

  it('keeps projects apart when comparing checkpoints', async () => {
    const backend = await start();
    const a = await project(backend, 'A');
    const b = await project(backend, 'B');
    const one = (await call(backend.port, `/api/v1/projects/${a.id}/checkpoints`, {
      method: 'POST', token: backend.adminToken, body: checkpointBody(),
    })).body;
    const two = (await call(backend.port, `/api/v1/projects/${b.id}/checkpoints`, {
      method: 'POST', token: backend.adminToken, body: checkpointBody(),
    })).body;
    expect((await call(backend.port, `/api/v1/checkpoints/${one.id}/compare?with=${two.id}`, {
      token: backend.adminToken,
    })).status).toBe(400);
    const resumed = await call(backend.port, `/api/v1/projects/${b.id}/resume`, { token: backend.adminToken });
    expect(resumed.body.checkpoint.id).toBe(two.id);
  });
});

describe('permissions and confirmation', () => {
  it('keeps checkpoint routes owner-only and confirms memories only by the owner', async () => {
    const backend = await start();
    const p = await project(backend, 'Owners');
    const agent = (await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Reader', permissions: [{ projectId: p.id, permission: 'read' }] },
    })).body;
    expect((await call(backend.port, `/api/v1/projects/${p.id}/checkpoints`, {
      token: agent.token,
    })).status).toBe(401);

    const m = await memory(backend, p.id);
    expect((await call(backend.port, `/api/v1/memories/${m.id}/confirm`, {
      method: 'POST', token: agent.token, body: { confirmed: true },
    })).status).toBe(401);
    const confirmed = await call(backend.port, `/api/v1/memories/${m.id}/confirm`, {
      method: 'POST', token: backend.adminToken, body: { confirmed: true },
    });
    expect(confirmed.body.confirmed).toBe(true);
  });
});

describe('migration 5', () => {
  it('upgrades a version 4 database without losing data', () => {
    const file = join(dir, 'v4.db');
    const now = new Date().toISOString();
    const old = openDatabase(file, migrations.slice(0, 4));
    old.prepare(`INSERT INTO projects (id, name, description, folder_path, tech_stack, created_at, updated_at)
      VALUES ('p1', 'Old', '', NULL, '[]', ?, ?)`).run(now, now);
    old.prepare(`INSERT INTO memories (id, project_id, category, content, importance, source_type,
      source_ref, status, confirmed, created_at, updated_at)
      VALUES ('m1', 'p1', 'discovery', 'old words', 3, 'manual_entry', NULL, 'active', 1, ?, ?)`)
      .run(now, now);
    closeDatabase(old);

    const upgraded = openDatabase(file);
    expect(databaseInfo(upgraded).schemaVersion).toBe(5);
    expect(upgraded.prepare('SELECT confirmed FROM memories WHERE id = ?').pluck().get('m1')).toBe(1);
    const tables = upgraded.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('checkpoints', 'handovers') ORDER BY name`).pluck().all();
    expect(tables).toEqual(['checkpoints', 'handovers']);
    closeDatabase(upgraded);
  });
});
