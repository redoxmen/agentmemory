import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBackend } from '../apps/backend/src';
import { closeDatabase, openDatabase } from '../packages/database/src';

let dir: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];

beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am p7 '))));
afterEach(async () => {
  for (const backend of running.splice(0)) await backend.stop('test end');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start() {
  const backend = await startBackend({ dataDir: dir, port: 0, mcpPort: 0, embeddings: false });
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
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

describe('Phase 7 read-only dashboard routes', () => {
  it('requires the admin token on every dashboard route', async () => {
    const backend = await start();
    for (const path of ['/api/v1/dashboard', '/api/v1/activity', '/api/v1/projects/any/handovers']) {
      expect((await call(backend.port, path)).status).toBe(401);
    }
  });

  it('reports real totals and per-project counts', async () => {
    const backend = await start();
    const token = backend.adminToken;
    const project = (await call(backend.port, '/api/v1/projects', {
      method: 'POST', token, body: { name: 'Dashboard project' },
    })).body;
    await call(backend.port, `/api/v1/projects/${project.id}/memories`, {
      method: 'POST', token, body: { category: 'discovery', content: 'Real row' },
    });
    await call(backend.port, `/api/v1/projects/${project.id}/memories`, {
      method: 'POST', token, body: { category: 'discovery', content: 'Outdated row' },
    });
    const outdated = (await call(backend.port, `/api/v1/projects/${project.id}/memories?status=active`, { token })).body
      .find((row: { content: string }) => row.content === 'Outdated row');
    await call(backend.port, `/api/v1/memories/${outdated.id}`, {
      method: 'PATCH', token, body: { status: 'outdated' },
    });
    await call(backend.port, `/api/v1/projects/${project.id}/tasks`, {
      method: 'POST', token, body: { title: 'Pending', priority: 3 },
    });
    const agent = (await call(backend.port, '/api/v1/agents', {
      method: 'POST', token,
      body: { name: 'Dash agent', permissions: [{ projectId: project.id, permission: 'read' }] },
    })).body;
    const checkpoint = (await call(backend.port, `/api/v1/projects/${project.id}/checkpoints`, {
      method: 'POST', token,
      body: { title: 'Dash checkpoint', summary: 'A checkpoint for dashboard totals.', nextAction: 'Continue' },
    })).body;

    const dashboard = await call(backend.port, '/api/v1/dashboard', { token });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.totals).toMatchObject({ projects: 1, activeMemories: 1, pendingTasks: 1 });
    expect(dashboard.body.totals.liveAgents).toBe(1);
    expect(dashboard.body.projects[0]).toMatchObject({
      id: project.id, activeMemories: 1, pendingTasks: 1, agents: 1,
    });
    expect(dashboard.body.projects[0].latestCheckpoint.id).toBe(checkpoint.id);
    expect(JSON.stringify(dashboard.body)).not.toContain(agent.token);
    expect(JSON.stringify(dashboard.body)).not.toContain(token);
  });

  it('returns safe activity fields in a bounded list', async () => {
    const backend = await start();
    const token = backend.adminToken;
    const project = (await call(backend.port, '/api/v1/projects', {
      method: 'POST', token, body: { name: 'Traffic project' },
    })).body;
    const agent = (await call(backend.port, '/api/v1/agents', {
      method: 'POST', token, body: { name: 'Traffic agent', permissions: [] },
    })).body;

    const db = openDatabase(join(dir, 'agentmemory.db'));
    try {
      db.prepare(`INSERT INTO request_events (agent_id, project_id, kind, name, duration_ms,
          request_bytes, response_bytes, success, error, created_at)
        VALUES (?, ?, 'tool', 'save_memory', 42, 100, 80, 1, NULL, ?)`)
        .run(agent.agent.id, project.id, new Date().toISOString());
      db.prepare(`INSERT INTO request_events (agent_id, project_id, kind, name, duration_ms,
          request_bytes, response_bytes, success, error, created_at)
        VALUES (?, ?, 'resource', 'agentmemory://memory/m1', 9, 40, 0, 0, 'Not permitted', ?)`)
        .run(agent.agent.id, null, new Date().toISOString());
    } finally {
      closeDatabase(db);
    }

    const activity = await call(backend.port, '/api/v1/activity?limit=10', { token });
    expect(activity.status).toBe(200);
    expect(activity.body).toHaveLength(2);
    const tool = activity.body.find((row: { kind: string }) => row.kind === 'tool');
    expect(tool).toMatchObject({
      agentName: 'Traffic agent', projectName: 'Traffic project', name: 'save_memory', success: true,
    });
    const resource = activity.body.find((row: { kind: string }) => row.kind === 'resource');
    expect(resource).toMatchObject({ success: false, error: 'Not permitted', projectName: null });
    for (const row of activity.body) {
      expect(Object.keys(row).sort()).toEqual([
        'agentId', 'agentName', 'createdAt', 'durationMs', 'error', 'id', 'kind', 'name',
        'projectId', 'projectName', 'requestBytes', 'responseBytes', 'success',
      ]);
    }
    expect(JSON.stringify(activity.body)).not.toContain(agent.token);

    expect((await call(backend.port, '/api/v1/activity?limit=9999', { token })).status).toBeGreaterThanOrEqual(400);
  });

  it('lists saved handovers without regenerating them', async () => {
    const backend = await start();
    const token = backend.adminToken;
    const project = (await call(backend.port, '/api/v1/projects', {
      method: 'POST', token, body: { name: 'Handover project' },
    })).body;
    const checkpoint = (await call(backend.port, `/api/v1/projects/${project.id}/checkpoints`, {
      method: 'POST', token,
      body: { title: 'Saved state', summary: 'A saved checkpoint for the handover.', nextAction: 'Read it' },
    })).body;
    const created = (await call(backend.port, `/api/v1/projects/${project.id}/handovers`, {
      method: 'POST', token, body: { checkpointId: checkpoint.id },
    })).body;

    const list = await call(backend.port, `/api/v1/projects/${project.id}/handovers`, { token });
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(created.id);
    expect(list.body[0].document.summary).toBe(created.document.summary);

    const latest = await call(backend.port, `/api/v1/projects/${project.id}/handovers/latest`, { token });
    expect(latest.body.id).toBe(created.id);

    expect((await call(backend.port, '/api/v1/projects/missing/handovers', { token })).status).toBe(404);
  });
});
