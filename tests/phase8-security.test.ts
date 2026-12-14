import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startBackend } from '../apps/backend/src';
import { createBackup } from '../packages/database/src';
import { credentialFile } from '../packages/credentials/src';

const ROOT = join(import.meta.dirname, '..');
const BRIDGE = join(ROOT, 'dist', 'js', 'bridge.cjs');

let dir: string;
let backend: Awaited<ReturnType<typeof startBackend>> | null = null;
const clients: Client[] = [];

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'am p8 security ')); });
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  if (backend) await backend.stop('test end').catch(() => {});
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function call(port: number, path: string, o: {
  method?: string; token?: string; body?: unknown; host?: string; origin?: string;
} = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = request({
      host: '127.0.0.1', port, path, method: o.method ?? 'GET', agent: false,
      headers: {
        ...(o.host ? { host: o.host } : {}),
        ...(o.origin ? { origin: o.origin } : {}),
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

async function start() {
  backend = await startBackend({ dataDir: dir, port: 0, mcpPort: 0, embeddings: false });
  return backend;
}

async function project(name: string) {
  return (await call(backend!.port, '/api/v1/projects', {
    method: 'POST', token: backend!.adminToken, body: { name },
  })).body as { id: string; name: string };
}

async function agent(name: string, permissions: { projectId: string; permission: 'read' | 'write' }[]) {
  return (await call(backend!.port, '/api/v1/agents', {
    method: 'POST', token: backend!.adminToken, body: { name, permissions },
  })).body as { agent: { id: string }; token: string };
}

async function connect(agentId: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BRIDGE, '--agent', agentId],
    env: { ...process.env, AGENTMEMORY_DATA_DIR: dir, AGENTMEMORY_EMBEDDINGS: 'off' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'phase8-security', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(transport);
  clients.push(client);
  return client;
}

const json = (result: any) => {
  const text = result.content?.[0]?.text ?? '';
  return { isError: result.isError === true, text, value: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};

describe('Phase 8 security boundaries', () => {
  it('rejects a foreign Host and any Origin on both local servers', async () => {
    const b = await start();
    expect((await call(b.port, '/api/v1/health', { host: 'evil.example' })).status).toBe(403);
    expect((await call(b.port, '/api/v1/health', { origin: 'http://evil.example' })).status).toBe(403);
    expect((await call(b.port, '/api/v1/health', { host: `127.0.0.1:${b.port}` })).status).toBe(200);
    expect((await call(b.mcpPort, '/mcp', { host: 'evil.example', method: 'POST', body: {} })).status).toBe(403);
    expect((await call(b.mcpPort, '/mcp', { origin: 'http://evil.example', method: 'POST', body: {} })).status).toBe(403);
  });

  it('keeps tokens out of the database, backup, logs and other users’ reach', async () => {
    const b = await start();
    const p = await project('Secrets');
    const a = await agent('Secret agent', [{ projectId: p.id, permission: 'read' }]);
    const backup = await createBackup(dir, join(dir, 'backup'));
    const database = readFileSync(join(dir, 'agentmemory.db'));
    const backupDb = readFileSync(backup.file);
    for (const secret of [b.adminToken, a.token]) {
      expect(database.includes(Buffer.from(secret))).toBe(false);
      expect(backupDb.includes(Buffer.from(secret))).toBe(false);
      expect(readFileSync(join(dir, 'backend.log'), 'utf8')).not.toContain(secret);
    }
    if (process.platform === 'win32') {
      for (const file of [
        join(dir, 'admin-token'),
        join(dir, 'runtime.json'),
        credentialFile(dir, a.agent.id),
      ]) {
        const acl = execFileSync('icacls', [file], { windowsHide: true }).toString();
        expect(acl).toMatch(/\(F\)/);
        expect(acl).not.toMatch(/BUILTIN\\Users|Everyone|Authenticated Users/i);
      }
    }
  });

  it('isolates projects and blocks admin routes, owner confirmation and permission changes', async () => {
    const b = await start();
    const mine = await project('Mine');
    const other = await project('Other');
    const writer = await agent('Writer', [{ projectId: mine.id, permission: 'write' }]);
    const reader = await agent('Reader', [{ projectId: mine.id, permission: 'read' }]);

    expect((await call(b.port, '/api/v1/projects', { token: writer.token })).status).toBe(401);
    expect((await call(b.port, `/api/v1/agents/${writer.agent.id}/revoke`, {
      method: 'POST', token: writer.token, body: {},
    })).status).toBe(401);

    const w = await connect(writer.agent.id);
    const listed = json(await w.callTool({ name: 'list_projects', arguments: {} }));
    expect(listed.value.map((row: { id: string }) => row.id)).toEqual([mine.id]);
    for (const tool of ['get_project', 'list_memories', 'search_memories', 'resume_project', 'get_latest_checkpoint']) {
      const result = json(await w.callTool({ name: tool, arguments: { projectId: other.id, q: 'x' } }));
      expect(result.isError, tool).toBe(true);
      expect(result.text).toContain('permission_denied');
    }
    const resource = await w.readResource({ uri: `agentmemory://projects/${other.id}` }).catch((error) => error);
    expect(resource).toBeInstanceOf(Error);
    const tools = (await w.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toEqual(expect.arrayContaining(['confirm_memory', 'set_permission', 'revoke_agent']));

    const r = await connect(reader.agent.id);
    const denied = json(await r.callTool({
      name: 'save_memory', arguments: { projectId: mine.id, category: 'discovery', content: 'Not allowed' },
    }));
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('permission_denied');
  });

  it('rejects a revoked agent on its next request', async () => {
    const b = await start();
    const p = await project('Revoked');
    const a = await agent('Short lived', [{ projectId: p.id, permission: 'read' }]);
    const client = await connect(a.agent.id);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await call(b.port, `/api/v1/agents/${a.agent.id}/revoke`, {
      method: 'POST', token: b.adminToken, body: {},
    });
    await expect(client.listTools()).rejects.toThrow();
  });
});
