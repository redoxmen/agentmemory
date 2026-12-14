import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlreadyRunningError, sign, startBackend } from '../apps/backend/src';

let dir: string;
const running: { stop: (r: string) => Promise<void> }[] = [];
const children: ChildProcess[] = [];
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am api '))));
afterEach(async () => {
  for (const b of running.splice(0)) await b.stop('test end');
  // Windows cannot delete a folder while a process still has files open in it.
  for (const c of children.splice(0)) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    const gone = new Promise((resolve) => c.once('exit', resolve));
    c.kill('SIGKILL');
    await gone;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start() {
  const backend = await startBackend({ dataDir: dir, port: 0 });
  running.push(backend);
  return backend;
}

function call(port: number, path: string, o: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = request({
      host: '127.0.0.1', port, path, method: o.method ?? 'GET', agent: false,
      headers: {
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...o.headers,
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

describe('local API', () => {
  it('requires the token and rejects foreign Host and Origin', async () => {
    const { port, adminToken: token } = await start();
    expect((await call(port, '/api/v1/health')).status).toBe(200);
    for (const path of ['/api/v1/status', '/api/v1/projects', '/api/v1/nothing']) {
      expect((await call(port, path)).status).toBe(401);
    }
    expect((await call(port, '/api/v1/projects', { token: 'wrong' })).status).toBe(401);
    expect((await call(port, '/api/v1/projects', { token, headers: { host: `evil.example:${port}` } })).status).toBe(403);
    expect((await call(port, '/api/v1/projects', { token, headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await call(port, '/api/v1/status', { token })).body.database.schemaVersion).toBe(5);
  });

  it('handles project CRUD, memories and invalid input', async () => {
    const { port, adminToken: token } = await start();
    const created = await call(port, '/api/v1/projects', { method: 'POST', token, body: { name: 'A' } });
    expect(created.status).toBe(201);
    const base = `/api/v1/projects/${created.body.id}`;
    expect((await call(port, base, { method: 'PATCH', token, body: { name: 'B' } })).body.name).toBe('B');
    expect((await call(port, `${base}/memories`, { method: 'POST', token, body: { category: 'discovery', content: 'hi' } })).status).toBe(201);
    expect((await call(port, `${base}/memories?limit=5`, { token })).body).toHaveLength(1);
    expect((await call(port, `${base}/memories?limit=9999`, { token })).status).toBe(400);
    expect((await call(port, '/api/v1/projects', { method: 'POST', token, body: { name: '' } })).status).toBe(400);
    expect((await call(port, '/api/v1/projects', { method: 'POST', token, body: { name: 'b' } })).status).toBe(409);
    expect((await call(port, base, { method: 'DELETE', token })).status).toBe(400);
    expect((await call(port, `${base}?confirm=true`, { method: 'DELETE', token })).status).toBe(204);
    expect((await call(port, base, { token })).status).toBe(404);
  });

  it('proves its identity and keeps tokens out of the log', async () => {
    const b = await start();
    const nonce = 'abcdefghijklmnop';
    const reply = await call(b.port, `/api/v1/identity?nonce=${nonce}`);
    expect(reply.body.signature).toBe(sign(b.readRuntime().instanceSecret, nonce));
    b.log('error', `leak ${b.adminToken} Authorization: Bearer abc.def`);
    const log = readFileSync(join(dir, 'backend.log'), 'utf8');
    expect(log).not.toContain(b.adminToken);
    expect(log).not.toContain('abc.def');
  });

  it('allows one instance per data folder and releases it on stop', async () => {
    const first = await start();
    await expect(startBackend({ dataDir: dir, port: 0 })).rejects.toThrow(AlreadyRunningError);
    await first.stop('test');
    expect(existsSync(join(dir, 'runtime.json'))).toBe(false);
    expect((await start()).adminToken).toBe(first.adminToken);
  });
});

describe('built backend process', () => {
  const launch = () => {
    const child = spawn(process.execPath, ['dist/js/backend.cjs'], {
      env: {
        ...process.env, AGENTMEMORY_DATA_DIR: dir, AGENTMEMORY_PORT: '0',
        AGENTMEMORY_EMBEDDINGS: 'off',
      }, stdio: 'ignore',
    });
    children.push(child);
    return child;
  };
  const exit = (c: ChildProcess) => new Promise<number | null>((r) => c.once('exit', (code) => r(code)));
  const runtime = async () => {
    for (let i = 0; i < 200; i++) {
      try {
        const r = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8'));
        if ((await call(r.port, '/api/v1/health')).status === 200) return r;
      } catch { /* not up yet; the loop fails loudly below */ }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('backend did not start');
  };

  it('exits 3 as a second copy, stops cleanly, and recovers after a kill', async () => {
    const first = launch();
    const { port } = await runtime();
    expect(await exit(launch())).toBe(3);
    const token = readFileSync(join(dir, 'admin-token'), 'utf8');
    const done = exit(first);
    expect((await call(port, '/api/v1/admin/shutdown', { method: 'POST', token })).status).toBe(202);
    expect(await done).toBe(0);

    const second = launch();
    await runtime();
    const killed = exit(second);
    second.kill('SIGKILL');
    await killed;
    rmSync(join(dir, 'runtime.json'));
    launch();
    expect((await runtime()).port).toBeGreaterThan(0);
  });
});
