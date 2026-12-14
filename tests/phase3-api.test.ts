import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBackend } from '../apps/backend/src';
import { FakeProvider, unit, waitFor } from './helpers/phase3';

let dir: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];

beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am p3 api '))));
afterEach(async () => {
  for (const backend of running.splice(0)) await backend.stop('test end');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function call(port: number, path: string, token?: string, init: { method?: string; body?: unknown } = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
    const req = request({
      host: '127.0.0.1', port, path, method: init.method ?? 'GET', agent: false,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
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

describe('search API with embeddings off', () => {
  it('keeps keyword search and reports the reason', async () => {
    const backend = await startBackend({ dataDir: dir, port: 0, embeddings: false });
    running.push(backend);
    const token = backend.adminToken;
    const project = await call(backend.port, '/api/v1/projects', token, { method: 'POST', body: { name: 'Api' } });
    await call(backend.port, `/api/v1/projects/${project.body.id}/memories`, token, {
      method: 'POST', body: { category: 'discovery', content: 'keyword only' },
    });

    const result = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=keyword`, token);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ mode: 'keyword', requestedMode: 'hybrid', count: 1 });
    expect(result.body.semantic).toMatchObject({ available: false, reason: 'embeddings_disabled' });

    const semantic = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=keyword&mode=semantic`, token);
    expect(semantic.body.mode).toBe('keyword');
    expect(semantic.body.results).toHaveLength(1);

    expect((await call(backend.port, '/api/v1/embeddings/status', token)).body.enabled).toBe(false);
    expect((await call(backend.port, '/api/v1/embeddings/reindex', token, { method: 'POST' })).body)
      .toMatchObject({ enabled: false, queued: false });
    expect((await call(backend.port, '/api/v1/embeddings/retry', token, { method: 'POST' })).body)
      .toMatchObject({ enabled: false, requeued: 0 });

    const rejected = await call(backend.port, '/api/v1/embeddings/status');
    expect(rejected.status).toBe(401);
    const badMode = await call(backend.port, `/api/v1/search?q=x&mode=fuzzy`, token);
    expect(badMode.status).toBe(400);
  });
});

describe('search API with a provider', () => {
  it('builds vectors, searches all modes and reindexes', async () => {
    const provider = new FakeProvider();
    provider.vectorFor('Routes use Fastify', unit(0));
    provider.vectorFor('semantic probe', unit(0));
    provider.vectorFor('Routes use Hono', unit(0));
    const backend = await startBackend({
      dataDir: dir, port: 0, embeddingProvider: provider,
      embeddingSettings: { intervalMs: 20, batchSize: 4 },
    });
    running.push(backend);
    expect(backend.embeddings).toBeDefined();
    const token = backend.adminToken;
    const project = await call(backend.port, '/api/v1/projects', token, { method: 'POST', body: { name: 'Api' } });
    const memory = await call(backend.port, `/api/v1/projects/${project.body.id}/memories`, token, {
      method: 'POST', body: { category: 'architecture', content: 'Routes use Fastify' },
    });

    const ready = async () => (await call(backend.port, '/api/v1/embeddings/status', token)).body;
    await waitFor(async () => {
      const status = await ready();
      return status.index?.status === 'active' && status.index.items === 1;
    }, 'index ready');
    const status = await ready();
    expect(status.provider).toMatchObject({ reachable: true, name: 'fake', model: 'fake-embed' });
    expect(status.index).toMatchObject({ dimension: 768, jobs: { completed: 1, failed: 0, pending: 0 } });

    const semantic = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=semantic%20probe&mode=semantic`, token);
    expect(semantic.body.mode).toBe('semantic');
    expect(semantic.body.semantic).toMatchObject({ available: true, distanceMetric: 'cosine' });
    expect(semantic.body.results[0]).toMatchObject({
      id: memory.body.id, content: 'Routes use Fastify', matchedBy: ['semantic'], category: 'architecture',
    });
    expect(semantic.body.results[0].similarity).toBeCloseTo(1, 4);

    const hybrid = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=fastify&mode=hybrid`, token);
    expect(hybrid.body.mode).toBe('hybrid');
    expect(hybrid.body.results[0]).toMatchObject({ id: memory.body.id, matchedBy: ['keyword', 'semantic'] });

    await call(backend.port, `/api/v1/memories/${memory.body.id}`, token, {
      method: 'PATCH', body: { content: 'Routes use Hono' },
    });
    await waitFor(async () => {
      const result = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=semantic%20probe&mode=semantic`, token);
      return result.body.results[0]?.content === 'Routes use Hono';
    }, 're-embedded after edit');

    const reindex = await call(backend.port, '/api/v1/embeddings/reindex', token, { method: 'POST' });
    expect(reindex.status).toBe(200);
    expect(reindex.body).toMatchObject({ enabled: true, queued: true });
    expect(typeof reindex.body.indexId).toBe('string');
    expect(typeof reindex.body.cleared).toBe('number');
    await waitFor(async () => {
      const status = await ready();
      return status.index?.status === 'active' && status.index.items === 1;
    }, 'reindexed');

    const retry = await call(backend.port, '/api/v1/embeddings/retry', token, { method: 'POST' });
    expect(retry.body.enabled).toBe(true);

    const deleted = await call(backend.port, `/api/v1/memories/${memory.body.id}?confirm=true`, token, { method: 'DELETE' });
    expect(deleted.status).toBe(204);
    const after = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=semantic%20probe&mode=semantic`, token);
    expect(after.body.results).toHaveLength(0);
  });

  it('tolerates a provider that is down at startup', async () => {
    const provider = new FakeProvider();
    provider.failInfo = true;
    const backend = await startBackend({
      dataDir: dir, port: 0, embeddingProvider: provider,
      embeddingSettings: { intervalMs: 20, batchSize: 4 },
    });
    running.push(backend);
    const token = backend.adminToken;
    const project = await call(backend.port, '/api/v1/projects', token, { method: 'POST', body: { name: 'Api' } });
    await call(backend.port, `/api/v1/projects/${project.body.id}/memories`, token, {
      method: 'POST', body: { category: 'discovery', content: 'still searchable' },
    });
    const result = await call(backend.port, `/api/v1/projects/${project.body.id}/search?q=searchable`, token);
    expect(result.status).toBe(200);
    expect(result.body.mode).toBe('keyword');
    expect(result.body.results).toHaveLength(1);
    const status = await call(backend.port, '/api/v1/embeddings/status', token);
    expect(status.body.provider.reachable).toBe(false);
  });
});
